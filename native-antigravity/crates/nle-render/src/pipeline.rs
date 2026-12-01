//! Native `wgpu` rendering pipeline with cached 3D LUT textures, aligned staging readback,
//! and graceful adapter/device error handling.

use crate::uniforms::{CompositorUniforms, Lut3dRgba8Upload, TransitionCompositeUniforms};
use std::sync::mpsc;
use thiserror::Error;

pub const COMPOSITOR_WGSL: &str = include_str!("../shaders/compositor.wgsl");
pub const TRANSITION_COMPOSITE_WGSL: &str = include_str!("../shaders/transition_composite.wgsl");

#[derive(Debug, Error)]
pub enum RenderError {
    #[error("no compatible GPU adapter found (Vulkan/Metal/DX12/GLES unavailable)")]
    NoAdapter,
    #[error("failed to request wgpu logical device: {0}")]
    DeviceRequest(String),
    #[error("invalid render target dimensions: {0}x{1} (must be > 0)")]
    InvalidDimensions(u32, u32),
    #[error("RGBA frame byte length mismatch: expected {expected}, got {actual}")]
    BufferSizeMismatch { expected: usize, actual: usize },
    #[error("GPU readback mapping failed: {0}")]
    ReadbackFailed(String),
    #[error("WGSL shader parse/validation failed: {0}")]
    ShaderValidation(String),
}

/// Compute `wgpu::COPY_BYTES_PER_ROW_ALIGNMENT` (256-byte) aligned row stride for RGBA8 textures.
pub fn aligned_bytes_per_row(width: u32) -> u32 {
    let unpadded = width.saturating_mul(4);
    let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
    unpadded.div_ceil(align) * align
}

/// Remove row alignment padding from a GPU staging buffer slice into a tightly packed RGBA8 buffer.
pub fn unpad_rgba_rows(padded: &[u8], width: u32, height: u32) -> Vec<u8> {
    let unpadded_row = (width as usize) * 4;
    let padded_row = aligned_bytes_per_row(width) as usize;
    let mut out = Vec::with_capacity(unpadded_row * (height as usize));
    for y in 0..(height as usize) {
        let start = y * padded_row;
        let end = start + unpadded_row;
        if end <= padded.len() {
            out.extend_from_slice(&padded[start..end]);
        }
    }
    out
}

/// Validate a WGSL shader string strictly using `naga` (works even without a hardware GPU).
pub fn validate_wgsl_source(source: &str) -> Result<naga::Module, RenderError> {
    let module = naga::front::wgsl::parse_str(source)
        .map_err(|e| RenderError::ShaderValidation(e.emit_to_string(source)))?;
    let mut validator = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    );
    validator
        .validate(&module)
        .map_err(|e| RenderError::ShaderValidation(format!("{e}")))?;
    Ok(module)
}

struct RenderTargets {
    width: u32,
    height: u32,
    primary_tex: wgpu::Texture,
    primary_view: wgpu::TextureView,
    secondary_tex: wgpu::Texture,
    secondary_view: wgpu::TextureView,
    output_tex: wgpu::Texture,
    output_view: wgpu::TextureView,
    staging_buf: wgpu::Buffer,
}

impl RenderTargets {
    fn new(device: &wgpu::Device, format: wgpu::TextureFormat, width: u32, height: u32) -> Self {
        let extent = wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let src_desc = |label| wgpu::TextureDescriptor {
            label: Some(label),
            size: extent,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        };
        let primary_tex = device.create_texture(&src_desc("ntk-primary-frame"));
        let primary_view = primary_tex.create_view(&wgpu::TextureViewDescriptor::default());
        let secondary_tex = device.create_texture(&src_desc("ntk-secondary-frame"));
        let secondary_view = secondary_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let output_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("ntk-compositor-output"),
            size: extent,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::COPY_SRC
                | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let output_view = output_tex.create_view(&wgpu::TextureViewDescriptor::default());

        let padded_bytes = (aligned_bytes_per_row(width) as u64) * (height as u64);
        let staging_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("ntk-readback-staging"),
            size: padded_bytes.max(256),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });

        Self {
            width,
            height,
            primary_tex,
            primary_view,
            secondary_tex,
            secondary_view,
            output_tex,
            output_view,
            staging_buf,
        }
    }
}

/// Real `wgpu` native compositor supporting both headless offscreen export/testing
/// and native OS window surface presentation.
pub struct WgpuCompositor {
    device: wgpu::Device,
    queue: wgpu::Queue,
    target_format: wgpu::TextureFormat,
    sampler: wgpu::Sampler,
    grade_bgl: wgpu::BindGroupLayout,
    grade_pipeline: wgpu::RenderPipeline,
    grade_uniform_buf: wgpu::Buffer,
    transition_bgl: wgpu::BindGroupLayout,
    transition_pipeline: wgpu::RenderPipeline,
    transition_uniform_buf: wgpu::Buffer,
    targets: RenderTargets,
    lut_cache_key: String,
    lut_tex: wgpu::Texture,
    lut_view: wgpu::TextureView,
}

impl WgpuCompositor {
    /// Initialize a headless `wgpu` compositor (for native export workers or GPU tests).
    /// Returns `Err(RenderError::NoAdapter)` cleanly on hosts without a GPU driver.
    pub fn new_headless(width: u32, height: u32) -> Result<Self, RenderError> {
        pollster::block_on(Self::new_headless_async(width, height))
    }

    pub async fn new_headless_async(width: u32, height: u32) -> Result<Self, RenderError> {
        if width == 0 || height == 0 {
            return Err(RenderError::InvalidDimensions(width, height));
        }
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
            backends: wgpu::Backends::all(),
            ..Default::default()
        });
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: None,
                force_fallback_adapter: false,
            })
            .await
            .ok_or(RenderError::NoAdapter)?;

        let (device, queue) = adapter
            .request_device(
                &wgpu::DeviceDescriptor {
                    label: Some("ntk-antigravity-device"),
                    required_features: wgpu::Features::empty(),
                    required_limits: wgpu::Limits::downlevel_defaults(),
                    memory_hints: wgpu::MemoryHints::Performance,
                },
                None,
            )
            .await
            .map_err(|e| RenderError::DeviceRequest(e.to_string()))?;

        Self::from_device(device, queue, wgpu::TextureFormat::Rgba8Unorm, width, height)
    }

    /// Construct the compositor on an existing `wgpu::Device` & `wgpu::Queue` (e.g., bound to a native surface).
    pub fn from_device(
        device: wgpu::Device,
        queue: wgpu::Queue,
        target_format: wgpu::TextureFormat,
        width: u32,
        height: u32,
    ) -> Result<Self, RenderError> {
        if width == 0 || height == 0 {
            return Err(RenderError::InvalidDimensions(width, height));
        }

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("ntk-linear-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });

        // 1. Grading + 3D LUT + Mask pipeline (`compositor.wgsl`)
        let grade_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("ntk-compositor-wgsl"),
            source: wgpu::ShaderSource::Wgsl(COMPOSITOR_WGSL.into()),
        });
        let grade_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("ntk-grade-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D3,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let grade_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("ntk-grade-pipeline-layout"),
            bind_group_layouts: &[&grade_bgl],
            push_constant_ranges: &[],
        });
        let grade_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("ntk-grade-pipeline"),
            layout: Some(&grade_layout),
            vertex: wgpu::VertexState {
                module: &grade_shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &grade_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        let grade_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("ntk-grade-uniforms"),
            size: std::mem::size_of::<CompositorUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        // 2. Dual-layer transition + blend-mode + watermark pipeline (`transition_composite.wgsl`)
        let tr_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("ntk-transition-wgsl"),
            source: wgpu::ShaderSource::Wgsl(TRANSITION_COMPOSITE_WGSL.into()),
        });
        let transition_bgl = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("ntk-transition-bgl"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 3,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: None,
                    },
                    count: None,
                },
            ],
        });
        let tr_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("ntk-transition-pipeline-layout"),
            bind_group_layouts: &[&transition_bgl],
            push_constant_ranges: &[],
        });
        let transition_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("ntk-transition-pipeline"),
            layout: Some(&tr_layout),
            vertex: wgpu::VertexState {
                module: &tr_shader,
                entry_point: Some("vs_main"),
                buffers: &[],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &tr_shader,
                entry_point: Some("fs_main"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: Some(wgpu::BlendState::REPLACE),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: wgpu::PipelineCompilationOptions::default(),
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        let transition_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("ntk-transition-uniforms"),
            size: std::mem::size_of::<TransitionCompositeUniforms>() as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let targets = RenderTargets::new(&device, target_format, width, height);
        let identity = Lut3dRgba8Upload::identity_2x2x2();
        let (lut_tex, lut_view) = upload_lut_texture(&device, &queue, &identity);

        Ok(Self {
            device,
            queue,
            target_format,
            sampler,
            grade_bgl,
            grade_pipeline,
            grade_uniform_buf,
            transition_bgl,
            transition_pipeline,
            transition_uniform_buf,
            targets,
            lut_cache_key: identity.cache_key,
            lut_tex,
            lut_view,
        })
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (self.targets.width, self.targets.height)
    }

    /// Resize offscreen render targets and staging readback buffers cleanly (dropping old GPU textures).
    pub fn resize(&mut self, width: u32, height: u32) -> Result<(), RenderError> {
        if width == 0 || height == 0 {
            return Err(RenderError::InvalidDimensions(width, height));
        }
        if self.targets.width == width && self.targets.height == height {
            return Ok(());
        }
        self.targets = RenderTargets::new(&self.device, self.target_format, width, height);
        Ok(())
    }

    fn ensure_lut_uploaded(&mut self, lut: Option<&Lut3dRgba8Upload>) {
        if let Some(l) = lut {
            if self.lut_cache_key != l.cache_key {
                let (tex, view) = upload_lut_texture(&self.device, &self.queue, l);
                self.lut_tex = tex;
                self.lut_view = view;
                self.lut_cache_key = l.cache_key.clone();
            }
        } else if self.lut_cache_key != "__identity_2x2x2__" {
            let identity = Lut3dRgba8Upload::identity_2x2x2();
            let (tex, view) = upload_lut_texture(&self.device, &self.queue, &identity);
            self.lut_tex = tex;
            self.lut_view = view;
            self.lut_cache_key = identity.cache_key;
        }
    }

    fn upload_rgba_to_texture(&self, texture: &wgpu::Texture, rgba: &[u8]) -> Result<(), RenderError> {
        let expected = (self.targets.width as usize) * (self.targets.height as usize) * 4;
        if rgba.len() != expected {
            return Err(RenderError::BufferSizeMismatch {
                expected,
                actual: rgba.len(),
            });
        }
        self.queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(self.targets.width * 4),
                rows_per_image: Some(self.targets.height),
            },
            wgpu::Extent3d {
                width: self.targets.width,
                height: self.targets.height,
                depth_or_array_layers: 1,
            },
        );
        Ok(())
    }

    fn readback_output(&self, mut encoder: wgpu::CommandEncoder) -> Result<Vec<u8>, RenderError> {
        let padded_bpr = aligned_bytes_per_row(self.targets.width);
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &self.targets.output_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &self.targets.staging_buf,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded_bpr),
                    rows_per_image: Some(self.targets.height),
                },
            },
            wgpu::Extent3d {
                width: self.targets.width,
                height: self.targets.height,
                depth_or_array_layers: 1,
            },
        );

        self.queue.submit(Some(encoder.finish()));

        let slice = self.targets.staging_buf.slice(..);
        let (tx, rx) = mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| RenderError::ReadbackFailed(e.to_string()))?
            .map_err(|e| RenderError::ReadbackFailed(format!("{e:?}")))?;

        let data = slice.get_mapped_range();
        let out = unpad_rgba_rows(&data, self.targets.width, self.targets.height);
        drop(data);
        self.targets.staging_buf.unmap();
        Ok(out)
    }

    /// Execute the full grading + 3D LUT + mask + optical transition WGSL pass on GPU and read back RGBA8.
    pub fn render_grade_frame(
        &mut self,
        rgba_input: &[u8],
        uniforms: &CompositorUniforms,
        lut: Option<&Lut3dRgba8Upload>,
    ) -> Result<Vec<u8>, RenderError> {
        self.upload_rgba_to_texture(&self.targets.primary_tex, rgba_input)?;
        self.ensure_lut_uploaded(lut);
        self.queue
            .write_buffer(&self.grade_uniform_buf, 0, bytemuck::bytes_of(uniforms));

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("ntk-grade-bg"),
            layout: &self.grade_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&self.targets.primary_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&self.lut_view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: self.grade_uniform_buf.as_entire_binding(),
                },
            ],
        });

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("ntk-grade-encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("ntk-grade-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.targets.output_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&self.grade_pipeline);
            pass.set_bind_group(0, &bind_group, &[]);
            pass.draw(0..6, 0..1);
        }
        self.readback_output(encoder)
    }

    /// Execute the dual-layer transition / blend-mode / watermark-inpaint WGSL pass on GPU and read back RGBA8.
    pub fn render_transition_composite(
        &mut self,
        outgoing_rgba: &[u8],
        incoming_rgba: &[u8],
        uniforms: &TransitionCompositeUniforms,
    ) -> Result<Vec<u8>, RenderError> {
        self.upload_rgba_to_texture(&self.targets.primary_tex, outgoing_rgba)?;
        self.upload_rgba_to_texture(&self.targets.secondary_tex, incoming_rgba)?;
        self.queue
            .write_buffer(&self.transition_uniform_buf, 0, bytemuck::bytes_of(uniforms));

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("ntk-transition-bg"),
            layout: &self.transition_bgl,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&self.targets.primary_view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&self.targets.secondary_view),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: self.transition_uniform_buf.as_entire_binding(),
                },
            ],
        });

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("ntk-transition-encoder"),
            });
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("ntk-transition-pass"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &self.targets.output_view,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });
            pass.set_pipeline(&self.transition_pipeline);
            pass.set_bind_group(0, &bind_group, &[]);
            pass.draw(0..6, 0..1);
        }
        self.readback_output(encoder)
    }
}

fn upload_lut_texture(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    lut: &Lut3dRgba8Upload,
) -> (wgpu::Texture, wgpu::TextureView) {
    let size = lut.size.max(2);
    let extent = wgpu::Extent3d {
        width: size,
        height: size,
        depth_or_array_layers: size,
    };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("ntk-lut-3d"),
        size: extent,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D3,
        format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture: &tex,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        &lut.rgba,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(size * 4),
            rows_per_image: Some(size),
        },
        extent,
    );
    let view = tex.create_view(&wgpu::TextureViewDescriptor {
        dimension: Some(wgpu::TextureViewDimension::D3),
        ..Default::default()
    });
    (tex, view)
}
