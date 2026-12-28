//! Static sRGB shape paints. Rasterize once into the retained RGBA texture.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Gradient {
    pub radial: bool,
    pub angle: f32,
    pub stops: Vec<Stop>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stop {
    offset: f32,
    color: [u8; 4],
}

impl Gradient {
    pub fn valid(&self) -> bool {
        self.angle.is_finite()
            && (-360.0..=360.0).contains(&self.angle)
            && (2..=16).contains(&self.stops.len())
            && self.stops.iter().all(|s| (0.0..=1.0).contains(&s.offset))
            && self
                .stops
                .windows(2)
                .all(|pair| pair[0].offset < pair[1].offset)
    }

    pub fn sampler(&self, width: usize, height: usize) -> impl Fn(usize, usize) -> [u8; 4] + '_ {
        let (w, h) = (width as f32, height as f32);
        let (sin, cos) = self.angle.to_radians().sin_cos();
        // CSS angles start at twelve o'clock and increase clockwise. The
        // linear extent is the projection of the bounding box on this axis.
        let extent = w * sin.abs() + h * cos.abs();
        move |x, y| {
            let dx = x as f32 + 0.5 - w * 0.5;
            let dy = y as f32 + 0.5 - h * 0.5;
            let t = if self.radial {
                2.0 * ((dx / w).powi(2) + (dy / h).powi(2)).sqrt()
            } else {
                0.5 + (dx * sin - dy * cos) / extent
            };
            let index = self.stops.partition_point(|stop| stop.offset < t);
            if index == 0 {
                return self.stops[0].color;
            }
            let a = &self.stops[index - 1];
            let Some(b) = self.stops.get(index) else {
                return a.color;
            };
            let fraction = (t - a.offset) / (b.offset - a.offset);
            let left = a.color[3] as f32 * (1.0 - fraction);
            let right = b.color[3] as f32 * fraction;
            let alpha = left + right;
            if alpha <= 0.0 {
                return [0; 4];
            }
            let mut out = [0; 4];
            for (i, channel) in out[..3].iter_mut().enumerate() {
                *channel =
                    ((left * a.color[i] as f32 + right * b.color[i] as f32) / alpha).round() as u8;
            }
            out[3] = alpha.round() as u8;
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transparent_stop_does_not_bleed_its_rgb() {
        let mut paint = Gradient {
            radial: false,
            angle: 90.0,
            stops: vec![
                Stop {
                    offset: 0.0,
                    color: [255, 0, 0, 0],
                },
                Stop {
                    offset: 1.0,
                    color: [0, 0, 255, 255],
                },
            ],
        };
        assert!(paint.valid());
        assert_eq!(paint.sampler(3, 3)(1, 1), [0, 0, 255, 128]);
        paint.radial = true;
        assert_eq!(paint.sampler(3, 3)(0, 0), [0, 0, 255, 240]);
        paint.stops[0].offset = 1.0;
        assert!(!paint.valid());
    }
}
