//! OpenVoice spectrograms and Spleeter analysis and synthesis.
const N: usize = 1024;
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut f32 {
    Box::into_raw(vec![0.0_f32; len].into_boxed_slice()) as *mut f32
}
#[no_mangle]
pub unsafe extern "C" fn release(ptr: *mut f32, len: usize) {
    if !ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}
#[no_mangle]
pub unsafe extern "C" fn spectrum(
    input: *const f32,
    len: usize,
    output: *mut f32,
    column_major: bool,
) {
    let frames = len / 256;
    if frames == 0 {
        return;
    }
    let wave = std::slice::from_raw_parts(input, len);
    let out = std::slice::from_raw_parts_mut(output, 513 * frames);
    let mut window = [0f32; N];
    let mut cs = [0f32; N / 2];
    let mut sn = [0f32; N / 2];
    for i in 0..N {
        let angle = -std::f32::consts::TAU * i as f32 / N as f32;
        window[i] = 0.5 - 0.5 * angle.cos();
        if i < N / 2 {
            cs[i] = angle.cos();
            sn[i] = angle.sin();
        }
    }
    for f in 0..frames {
        let mut re = [0f32; N];
        let mut im = [0f32; N];
        for i in 0..N {
            let p = f as isize * 256 + i as isize - 384;
            let period = 2 * (len - 1) as isize;
            let v = p.rem_euclid(period);
            let idx = v.min(period - v) as usize;
            re[i.reverse_bits() >> (usize::BITS - 10)] = wave[idx] * window[i];
        }
        let mut size = 2;
        while size <= N {
            let half = size / 2;
            for base in (0..N).step_by(size) {
                for k in 0..half {
                    let a = base + k;
                    let b = a + half;
                    let j = k * N / size;
                    let x = re[b] * cs[j] - im[b] * sn[j];
                    let y = re[b] * sn[j] + im[b] * cs[j];
                    re[b] = re[a] - x;
                    im[b] = im[a] - y;
                    re[a] += x;
                    im[a] += y;
                }
            }
            size *= 2;
        }
        for k in 0..513 {
            out[if column_major {
                k * frames + f
            } else {
                f * 513 + k
            }] = (re[k] * re[k] + im[k] * im[k] + 1e-6).sqrt();
        }
    }
}

// Spleeter masks use a 4096-sample periodic Hann window and 1024-sample hop.
const B: usize = 4096;
fn transform(re: &mut [f32; B], im: &mut [f32; B], inverse: bool, roots: &[(f32, f32)]) {
    for i in 0..B {
        let j = i.reverse_bits() >> (usize::BITS - 12);
        if j > i {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut size = 2;
    while size <= B {
        let half = size / 2;
        for base in (0..B).step_by(size) {
            for k in 0..half {
                let a = base + k;
                let b = a + half;
                let (cs, sn) = roots[k * B / size];
                let sin = if inverse { -sn } else { sn };
                let x = re[b] * cs - im[b] * sin;
                let y = re[b] * sin + im[b] * cs;
                re[b] = re[a] - x;
                im[b] = im[a] - y;
                re[a] += x;
                im[a] += y;
            }
        }
        size *= 2;
    }
}
fn tables() -> (Vec<f32>, Vec<(f32, f32)>) {
    let angle = -std::f32::consts::TAU / B as f32;
    (
        (0..B)
            .map(|k| 0.5 - 0.5 * (angle * k as f32).cos())
            .collect(),
        (0..B / 2)
            .map(|k| {
                let a = angle * k as f32;
                (a.cos(), a.sin())
            })
            .collect(),
    )
}
#[no_mangle]
pub unsafe extern "C" fn analyse(input: *const f32, frames: usize, spec: *mut f32, mag: *mut f32) {
    analyse_bins::<1024>(input, frames, spec, mag)
}
#[no_mangle]
pub unsafe extern "C" fn analyse_wide(
    input: *const f32,
    frames: usize,
    spec: *mut f32,
    mag: *mut f32,
) {
    analyse_bins::<1536>(input, frames, spec, mag)
}
// The temporal hop and full complex spectrum are identical for both models.
unsafe fn analyse_bins<const WIDTH: usize>(
    input: *const f32,
    frames: usize,
    spec: *mut f32,
    mag: *mut f32,
) {
    if frames == 0 {
        return;
    }
    let x = std::slice::from_raw_parts(input, (frames - 1) * 1024 + B);
    let c = std::slice::from_raw_parts_mut(spec, frames * 4098);
    let m = std::slice::from_raw_parts_mut(mag, frames * WIDTH);
    let (w, roots) = tables();
    for t in 0..frames {
        let mut re = [0.; B];
        let mut im = [0.; B];
        for i in 0..B {
            re[i] = x[t * 1024 + i] * w[i];
        }
        transform(&mut re, &mut im, false, &roots);
        for k in 0..2049 {
            c[t * 4098 + k * 2] = re[k];
            c[t * 4098 + k * 2 + 1] = im[k];
            if k < WIDTH {
                m[t * WIDTH + k] = re[k].hypot(im[k]);
            }
        }
    }
}

// Keep the narrow model's original extension. For the wide model use the
// measured 13.8–16.5 kHz band instead of letting bass and mids steer treble.
// The same source powers and fade are used for every stem, so complementary
// masks still sum to one up to Nyquist, even in a silent upper band.
pub(crate) fn frame_mask(row: &[f32], spectrum: &[f32], gains: &mut [f32; 2049]) {
    let width = row.len();
    let (low, high) = gains.split_at_mut(width);
    if width == 1024 {
        low.copy_from_slice(row);
        high.fill(row.iter().sum::<f32>() / 1024.);
        return;
    }
    for (gain, &value) in low.iter_mut().zip(row) {
        *gain = if value.is_finite() {
            value.clamp(0., 1.)
        } else {
            0.
        };
    }
    const BAND: usize = 256;
    let mut total = 0.0;
    let mut weighted = 0.0;
    for k in width - BAND..width {
        let re = spectrum[2 * k] as f64;
        let im = spectrum[2 * k + 1] as f64;
        let energy = re * re + im * im;
        if energy.is_finite() {
            total += energy;
            weighted += energy * low[k] as f64;
        }
    }
    let mean = if total > 1e-20 {
        (weighted / total) as f32
    } else {
        low[width - BAND..].iter().sum::<f32>() / BAND as f32
    };
    // Smoothly extend the last measured bin over about 690 Hz.
    const FADE: usize = 64;
    let edge = low[width - 1];
    for (i, gain) in high[..FADE].iter_mut().enumerate() {
        let x = (i + 1) as f32 / FADE as f32;
        *gain = edge + (mean - edge) * (x * x * (3. - 2. * x));
    }
    high[FADE..].fill(mean);
}

#[no_mangle]
pub unsafe extern "C" fn reconstruct(
    spec: *const f32,
    mask: *const f32,
    frames: usize,
    output: *mut f32,
) {
    reconstruct_bins::<1024>(spec, mask, frames, output)
}
#[no_mangle]
pub unsafe extern "C" fn reconstruct_wide(
    spec: *const f32,
    mask: *const f32,
    frames: usize,
    output: *mut f32,
) {
    reconstruct_bins::<1536>(spec, mask, frames, output)
}
unsafe fn reconstruct_bins<const WIDTH: usize>(
    spec: *const f32,
    mask: *const f32,
    frames: usize,
    output: *mut f32,
) {
    if frames == 0 {
        return;
    }
    let c = std::slice::from_raw_parts(spec, frames * 4098);
    let m = std::slice::from_raw_parts(mask, frames * WIDTH);
    let out = std::slice::from_raw_parts_mut(output, (frames - 1) * 1024 + B);
    out.fill(0.);
    let (w, roots) = tables();
    let mut weights = vec![0.; out.len()];
    let mut gains = [0.; 2049];
    for t in 0..frames {
        let mut re = [0.; B];
        let mut im = [0.; B];
        let row = &m[t * WIDTH..(t + 1) * WIDTH];
        let spectrum = &c[t * 4098..(t + 1) * 4098];
        frame_mask(row, spectrum, &mut gains);
        for k in 0..2049 {
            re[k] = spectrum[k * 2] * gains[k];
            im[k] = spectrum[k * 2 + 1] * gains[k];
            if k > 0 && k < B / 2 {
                re[B - k] = re[k];
                im[B - k] = -im[k];
            }
        }
        transform(&mut re, &mut im, true, &roots);
        for i in 0..B {
            out[t * 1024 + i] += re[i] * w[i] / B as f32;
            weights[t * 1024 + i] += w[i] * w[i];
        }
    }
    for (x, sum) in out.iter_mut().zip(weights) {
        if sum > 1e-8 {
            *x /= sum;
        } else {
            *x = 0.;
        }
    }
}
