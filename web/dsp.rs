//! Linear spectrogram used by the OpenVoice reference encoder and converter.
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
    let x = std::slice::from_raw_parts(input, (frames - 1) * 1024 + B);
    let c = std::slice::from_raw_parts_mut(spec, frames * 4098);
    let m = std::slice::from_raw_parts_mut(mag, frames * 1024);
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
            if k < 1024 {
                m[t * 1024 + k] = re[k].hypot(im[k]);
            }
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn reconstruct(
    spec: *const f32,
    mask: *const f32,
    frames: usize,
    output: *mut f32,
) {
    let c = std::slice::from_raw_parts(spec, frames * 4098);
    let m = std::slice::from_raw_parts(mask, frames * 1024);
    let out = std::slice::from_raw_parts_mut(output, (frames - 1) * 1024 + B);
    out.fill(0.);
    let (w, roots) = tables();
    let mut weights = vec![0.; out.len()];
    for t in 0..frames {
        let mut re = [0.; B];
        let mut im = [0.; B];
        let row = &m[t * 1024..(t + 1) * 1024];
        let high = row.iter().sum::<f32>() / 1024.;
        for k in 0..2049 {
            let gain = if k < 1024 { row[k] } else { high };
            re[k] = c[t * 4098 + k * 2] * gain;
            im[k] = c[t * 4098 + k * 2 + 1] * gain;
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
