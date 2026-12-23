use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use std::fs;
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn pcm_spec(rate: u32) -> WavSpec {
    WavSpec {
        channels: 1,
        sample_rate: rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    }
}

// Two streaming passes apply a single gain to the mix, keeping channel balances intact.
pub fn mix(out: &Path, tracks: &[PathBuf]) -> Result<()> {
    if tracks.is_empty() {
        return Err("At least one track is required.".into());
    }
    let mut files = tracks
        .iter()
        .map(WavReader::open)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let spec = files[0].spec();
    let duration = files[0].duration();
    if duration == 0
        || spec != pcm_spec(spec.sample_rate)
        || files
            .iter()
            .any(|r| r.spec() != spec || r.duration() != duration)
    {
        return Err("Mixing requires mono PCM16 tracks of equal length and sample rate.".into());
    }
    let mut peak: i32 = 0;
    for pass in 0..2 {
        let gain = (32112.0 / peak.max(1) as f64).min(1.0);
        let mut writer = if pass == 1 {
            Some(WavWriter::create(out, spec)?)
        } else {
            None
        };
        for file in &mut files {
            file.seek(0)?;
        }
        let mut n = duration;
        while n > 0 {
            let count = n.min(65536) as usize;
            let mut sum = vec![0i32; count];
            for file in &mut files {
                for (dest, sample) in sum.iter_mut().zip(file.samples::<i16>().take(count)) {
                    *dest += i32::from(sample?);
                }
            }
            if let Some(w) = writer.as_mut() {
                for x in sum {
                    w.write_sample((x as f64 * gain).round() as i16)?;
                }
            } else {
                peak = peak.max(sum.iter().map(|x| x.abs()).max().unwrap_or(0));
            }
            n -= count as u32;
        }
        if let Some(w) = writer {
            w.finalize()?;
        }
    }
    Ok(())
}

// Keep speech and its immediate context in bounded clips suitable for RVC training.
pub fn collect(input: &Path, dest: &Path) -> Result<()> {
    let mut r = WavReader::open(input)?;
    let spec = r.spec();
    if spec != pcm_spec(spec.sample_rate) {
        return Err("Sample collection requires mono PCM16.".into());
    }
    fs::create_dir_all(dest)?;
    let frame = (spec.sample_rate as usize / 50).max(1);
    let mut clip = Vec::new();
    let mut silence = 0usize;
    let mut speech = 0usize;
    let mut index = 0usize;
    let mut previous = std::collections::VecDeque::new();
    let mut samples = r.samples::<i16>();
    loop {
        let block = samples
            .by_ref()
            .take(frame)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let done = block.is_empty();
        let energy: f64 = block.iter().map(|&v| f64::from(v).powi(2)).sum();
        let active = !done && energy > (block.len() as f64 * 92.0f64.powi(2));
        if active {
            if clip.is_empty() {
                clip.extend(previous.drain(..));
            }
            silence = 0;
            speech += block.len();
        } else {
            silence += block.len();
        }
        if !clip.is_empty() || active {
            clip.extend_from_slice(&block);
        }
        if !clip.is_empty()
            && (done || silence >= frame * 15 || clip.len() >= spec.sample_rate as usize * 4)
        {
            if speech >= (spec.sample_rate as usize * 35 / 100) {
                let keep = clip.len().saturating_sub(silence.saturating_sub(frame * 5));
                let mut w = WavWriter::create(dest.join(format!("{index:06}.wav")), spec)?;
                for &s in &clip[..keep] {
                    w.write_sample(s)?;
                }
                w.finalize()?;
                index += 1;
            }
            clip.clear();
            speech = 0;
            silence = 0;
            previous.clear();
        }
        if done {
            break;
        }
        if clip.is_empty() {
            previous.extend(block);
            while previous.len() > frame * 5 {
                previous.pop_front();
            }
        }
    }
    if index == 0 {
        return Err("This recording does not contain enough speech to train a voice.".into());
    }
    println!("{index} training clips ready.");
    Ok(())
}
