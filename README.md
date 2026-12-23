# Voice Map

Linux ve Apple Silicon macOS için yerel konuşmacı ayırma, ses modeli eğitimi ve kişi başına RVC dönüşümü. Rust uygulaması sistem tarayıcısında yalnızca bu bilgisayarın erişebildiği bir stüdyo açar. Ses kayıtları ve eğitim örnekleri cihazda kalır. İlk kullanımda gerekli işlem motorları ve ağırlıklar indirilir. Model kataloğu çevrimiçidir.

## Kurulum

Debian / Ubuntu / Pop!_OS **amd64** için Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/Tihulu/voice-map/v0.1.2/install.sh | sh
```

Apple Silicon **M1–M4 ve sonrası**, macOS 14+ için Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/Tihulu/voice-map/v0.1.2/install.sh | sh
```

[Sürüm dosyaları ve SHA256SUMS](https://github.com/Tihulu/voice-map/releases/tag/v0.1.2) · [Debian paketi](https://github.com/Tihulu/voice-map/releases/download/v0.1.2/voice-map_0.1.2_amd64.deb) · [Apple Silicon DMG](https://github.com/Tihulu/voice-map/releases/download/v0.1.2/Voice-Map-0.1.2-arm64.dmg)

Linux'ta uygulamalar menüsünden **Voice Map** veya Terminal'de `voice-map` ile aç. Mac kurulum komutu uygulamayı `~/Applications/Voice Map.app` konumuna koyar. DMG ile elle kurmak için uygulamayı Applications klasörüne sürükle. macOS paketi ad hoc imzalıdır. Apple Developer ID ile noter onayı yoktur. Arayüzü kapatmak için **Uygulamadan çık** düğmesini kullan.

## Dört kişinin kaydını dönüştürme

1. **Stüdyo** sekmesinde kaynak dosyayı, proje klasörünü ve konuşmacı sayısını seç. Varsayılan dört, desteklenen aralık 2–8.
2. Sırayla konuşulan kayıtlar için **Konuşma sırasına göre** modunu kullan. Sherpa‑ONNX, Reverb ve WeSpeaker kimin ne zaman konuştuğunu saptar. Bu modda çakışan bölüm birden çok kanalda duyulabilir. **PixIT** aynı anda konuşanları akustik olarak ayırmayı dener. İlk PixIT indirmesi ücretsiz Hugging Face hesabı, [ayırma modeli](https://huggingface.co/pyannote/separation-ami-1.0) ve [işlem hattı](https://huggingface.co/pyannote/speech-separation-ami-1.0) erişim şartlarının kabulü ve bir okuma anahtarı gerektirir. Anahtar oturum dosyasına yazılmaz. PixIT'in yerel 5 saniyelik pencereleri en fazla üç sesi modeller.
3. **Kişi kanallarını oluştur** seçeneğine bas. Uzun kaydın farklı noktalarından kimlik örnekleri seçilir. İstersen her konuşmacı için kısa, tek kişilik bir başlangıç-bitiş aralığı gir. Bunların sırası kanal numarasını belirler. Kaynak kanalları dinle. Kontrol uyarılarını açıp bildirilen bölümleri dinle. Ayrı, hizalı WAV dosyaların zaten varsa **Hazır WAV ekle** ile bunları kullan.
4. **Ses modelleri** sekmesinden yerel `.pth` dosyanı ve varsa aynı sesin `.index` dosyasını içe aktar. Katalogda model adına veya RVC sözcüğüne göre ara, model kartını aç, bir `.pth` veya RVC içeren `.zip` seç ve indir. RVC v1/v2 çıkarım ağırlıkları desteklenir. Eğitim kontrol noktaları (`G_*`, `D_*`), TTS ve diğer model mimarileri RVC çıkarım dosyasından farklıdır. Modele ait kullanım koşulları model kartındadır.
5. Stüdyodaki **her kanalın yanından ayrı hedef modelini** seç. Bazı kişilerin özgün sesini bırakabilir veya aynı modeli birkaç kişiye atayabilirsin. Perdeyi yarım ses olarak ayarla (varsayılan 0). **Kanalları ve karışımı oluştur** düğmesi her kişi için hizalı 40 kHz mono `yeni_1.wav` vb. ile `karisim.wav` üretir. Logic veya Audacity'de tüm kanalları 00:00 noktasına yerleştir.

## Kendi ses ağırlığını üretme

**Eğitim** sekmesinde **Mikrofondan örnek kaydet** ile yeni konuşma örnekleri al, tek kişiye ait ses dosyaları ekle veya yeni ayırdığın kanalı seç. Mikrofon kaydı yerel Recordings klasörüne eklenir. **Konuşma kesitlerini çıkar** ile veri kümesini dinleyip kontrol edebilirsin. İşitilebilen başka kişileri içeren örnekleri düzelt. İstersen düzelttiğin dosyaları yeni eğitim kaynağı olarak seç. Model adını, epoch ve batch değerini gir, **Modeli eğit** düğmesini kullan. Rust, eğitim konuşmalarını en fazla dört saniyelik dosyalara böler. Kısa cümleler ve son kesitler de saklanır. Uygulama bu kesitlerden RMVPE perde ve ContentVec özelliklerini çıkarır, 40 kHz RVC HiFi-GAN eğitir ve çıkarım `.pth` dosyasını kütüphaneye ekler. Applio bir indeks ürettiğinde onu da kaydeder. Eğitim sonucundaki düğme gerçek dosyayı gösterir. Eğitimde kendi sesini veya kullanma iznin olan kayıtları kullan.

## Performans ve proje dosyaları

- Rust yönetim katmanı uzun işleri ayrı süreç grubunda çalıştırır. Örnek toplama ve iki geçişli, taşmayı önleyen WAV karışımı Rust'ta akış halinde yapılır. Motorlar ayrı sanal ortamlarda, ilk ihtiyaçta kurulur. Python'u veya CUDA araç zincirini elle kurmak gerekmez.
- RVC, NVIDIA sürücüsü görüldüğünde CUDA 12.8 PyTorch tekerleklerini kullanır (RTX 5080 / Blackwell için). Apple Silicon'da Metal/MPS seçilir. Mac'te eğitim, birleşik belleği korumak için veriyi tek süreçte okur. Bazı işlemler CPU'da yürür. Hızlı konuşmacı analizi iki platformda da ONNX CPU kullanır. PixIT NVIDIA'da CUDA, Mac'te CPU kullanır.
- Ayırma 90 saniyelik, RVC dönüşümü 12 saniyelik bölümlerde yapılır. Kanaldaki sessiz başlangıç ve bitişler dönüşümden önce atlanır ve asıl konumlarına geri yerleştirilir. Tam sessiz bölümler sinir ağına gönderilmez ve sıra bazlı ayırmanın ara dosyaları kayıpsız sıkıştırılır. Bir bölümde daha az konuşmacı tanınırsa program, o bölümdeki konuşmaları başlangıçtaki ses örnekleriyle yeniden karşılaştırır ve bölümü dinleme listesinde işaretler. Çakışan sınırlar birleştirilir. Aynı girdilerle yeniden başlatıldığında tamamlanan parçalar kullanılır. Bir kişinin eşlemesini değiştirmek diğer kişilerin dönüşüm önbelleğini geçerli bırakır.
- İlk denemede, dört kişinin de duyulduğu kısa bir bölüm seç. Tüm işin süresi konuşma yoğunluğu, donanım ve seçilen yönteme bağlıdır. Saatler süren kayıtlarda birden fazla GB boş alan gerekir. Tamamlanmış WAV dosyalarını dinledikten sonra projedeki ara `blocks` ve `.voice-map` önbelleklerini silebilirsin. Eğitim tekrarlarına döneceksen eğitim denetim noktalarını sakla.
- Varsayılan proje ve model verileri Linux'ta `~/.local/share/voice-map`, Mac'te `~/Library/Application Support/Voice Map` altındadır. **Proje klasörü** düğmesi ses ve eğitim çıktılarını başka diske yazabilir.
- Kaynaktan: Rust 1.91.1+ ile `cargo run --release`. Üretim paketleri `packaging/` altından hazırlanır. Model indirme ayrı bir ön hazırlık işlemidir. Kayıtları işleyen süreç ve alt süreçlerde Linux seccomp ve macOS sandbox profili dış IP bağlantılarını engeller. İlk PixIT kurulumunda bir Python bağımlılığını derlemek için macOS Komut Satırı Araçları gerekebilir. Arayüz harici JavaScript veya font yüklemez. Ağırlık veri biçimleri ve model lisansları upstream projelerine aittir.

[Applio](https://github.com/IAHispano/Applio) · [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) · [Reverb diarization](https://huggingface.co/Revai/reverb-diarization-v1) · [PixIT](https://huggingface.co/pyannote/speech-separation-ami-1.0)

## Doğrulama

`tests/native_smoke.py` derlenmiş uygulamayı açar ve WAV örnek sayısını, karışım seviyesini, mikrofon eğitim kesitlerini ve dosya önizlemeyi sınar. `tests/engine_smoke.py` herkese açık dört konuşmacılı örneği gerçek modellerle ayırır. `tests/ui_smoke.cjs` Chrome ile sekmeleri, mikrofon kaydını ve model ayarlarını kullanır. GitHub Actions kurulum dosyalarını Linux ve Apple Silicon macOS üzerinde derler.
