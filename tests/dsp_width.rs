// rustc --edition=2021 --test tests/dsp_width.rs -o /tmp/dsp-width && /tmp/dsp-width
// Numerical masks and zero buffers only. No weights or recordings required.
#[path = "../web/dsp.rs"]
mod dsp;

#[test]
fn narrow_retains_the_original_mean() {
    let mut mask = [0.; 1024];
    mask[..256].fill(1.);
    let mut gains = [0.; 2049];
    dsp::frame_mask(&mask, &[1.; 4098], &mut gains);
    assert_eq!(gains[..1024], mask);
    assert!(gains[1024..].iter().all(|&g| g == 0.25));
}

#[test]
fn upper_band_uses_local_complex_energy_and_preserves_complements() {
    let mut spectrum = [0.; 4098];
    spectrum[2] = 1000.; // Strong low-frequency energy outside the estimate.
    spectrum[2 * 1300] = 1.;
    spectrum[2 * 1340 + 1] = 2.;
    let mut mask = [1.; 1536];
    mask[1340] = 0.;
    let mut a = [0.; 2049];
    let mut b = [0.; 2049];
    dsp::frame_mask(&mask, &spectrum, &mut a);
    dsp::frame_mask(&mask.map(|v| 1. - v), &spectrum, &mut b);
    assert_eq!(a[..1536], mask);
    assert!((a[2048] - 0.2).abs() < 1e-6);
    assert!((a[1536] - a[1535]).abs() < 0.001);
    assert!(a[1535..]
        .windows(2)
        .all(|pair| (pair[0] - pair[1]).abs() < 0.02));
    for (x, y) in a.iter().zip(b) {
        assert!((x + y - 1.).abs() < 1e-6);
    }
}

#[test]
fn silent_upper_band_is_finite_and_ignores_low_frequencies() {
    let mut mask = [1.; 1536];
    mask[1280..].fill(0.125);
    let mut gains = [0.; 2049];
    dsp::frame_mask(&mask, &[0.; 4098], &mut gains);
    assert!(gains[1536..].iter().all(|&g| g == 0.125));
    mask[1535] = f32::NAN;
    dsp::frame_mask(&mask, &[0.; 4098], &mut gains);
    assert!(gains.iter().all(|g| g.is_finite()));
}

#[test]
fn both_abis_use_the_same_hop_and_write_exactly_the_expected_width() {
    const FRAMES: usize = 3;
    const SAMPLES: usize = (FRAMES - 1) * 1024 + 4096;
    let input = [0.; SAMPLES];
    for wide in [false, true] {
        let bins = FRAMES * if wide { 1536 } else { 1024 };
        let mut spec = vec![1.; FRAMES * 4098 + 1];
        let mut mag = vec![1.; FRAMES * 1536 + 1];
        let mut output = vec![1.; SAMPLES + 1];
        let analyse = if wide {
            dsp::analyse_wide
        } else {
            dsp::analyse
        };
        let rebuild = if wide {
            dsp::reconstruct_wide
        } else {
            dsp::reconstruct
        };
        unsafe {
            analyse(input.as_ptr(), FRAMES, spec.as_mut_ptr(), mag.as_mut_ptr());
            rebuild(spec.as_ptr(), mag.as_ptr(), FRAMES, output.as_mut_ptr());
        }
        for (buffer, len) in [(&spec, FRAMES * 4098), (&mag, bins), (&output, SAMPLES)] {
            assert!(buffer[..len].iter().all(|&v| v == 0.));
            assert!(buffer[len..].iter().all(|&v| v == 1.));
        }
    }
}
