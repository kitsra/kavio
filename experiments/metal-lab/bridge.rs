// Compiled only in the lab copy. Keep the existing CPU rasterizer and transforms.
use super::*;

impl Renderer {
    pub fn write_metal(&self, out: &mut impl Write) -> std::io::Result<()> {
        let scene = &self.scene;
        let word = |n: usize| (n as u32).to_le_bytes();
        for n in [scene.width, scene.height, scene.frames, scene.layers.len()] {
            out.write_all(&word(n))?;
        }
        out.write_all(&scene.background)?;
        for (layer, surface) in scene.layers.iter().zip(&self.surfaces) {
            out.write_all(&word(layer.width))?;
            out.write_all(&word(layer.height))?;
            match surface {
                Pixels::Solid(c) => {
                    out.write_all(&word(0))?;
                    out.write_all(c)?;
                }
                Pixels::Rgba(data) => {
                    out.write_all(&word(data.len()))?;
                    out.write_all(data)?;
                }
                _ => return Err(std::io::Error::other("dynamic surfaces unsupported")),
            }
        }
        for frame in 0..scene.frames {
            for layer in &scene.layers {
                let mut record = [0f32; 7];
                if (layer.start..layer.end).contains(&frame) {
                    let s = &layer.states[layer.states.partition_point(|s| s.frame <= frame) - 1];
                    if s.scale.abs() >= 0.00001 {
                        if let Some(inv) = transitions::lab_inverse(layer, s) {
                            record[..3].copy_from_slice(&inv[0]);
                            record[3..6].copy_from_slice(&inv[1]);
                            record[6] = s.opacity;
                        }
                    }
                }
                for v in record {
                    out.write_all(&v.to_le_bytes())?;
                }
            }
        }
        out.flush()
    }
}
