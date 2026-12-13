# AR Generator — Project Summary

**Status:** Phase 1 working locally. Last updated 14 Dec 2026.
**Repo:** `C:\Users\Eman\Desktop\AR Generator` — git, tags `baseline-v1`, `v0.2-popup`.

---

## English

### What it is

A browser-only tool that turns any picture into an AR **pop-up card**. You drop
in a picture; the browser cuts out the object visible in it, extrudes that
silhouette into a thin 3D slab textured with the original image, and then the
camera pins that slab onto the physical picture when it sees it.

Nothing is uploaded. The cutout, the 3D geometry and the AR tracking data are all
computed on the device.

### Why

Two goals, in order:

1. **AR for people who are not technical.** Open a page, pick a picture, point a
   camera. No app install, no account, no 3D software, no file management.
2. **Later: a learning aid for autistic children.** A picture becomes an object
   that responds to being looked at.

### The design decision

Two approaches were on the table:

**A. A 3D asset builder.** Give the user a panel to build a simple 3D object,
then attach it to the picture. *Rejected for phase 1* — a 3D builder is a
professional tool. If phase 1 must feel effortless, every extra control is a
place a non-technical user gets stuck.

**B. The system rebuilds the pictured object in 3D.** Kept, but **not** by 3D
reconstruction. Single-image 3D reconstruction needs a hosted GPU model, takes
20+ seconds, and often returns something that does not resemble the picture. For
a child's flashcard, "sometimes the elephant looks like a melted potato" is a
failure, not a feature. It also cannot run in the browser.

**Chosen: silhouette extrusion.** Trace the visible outline, extrude it into a
slab, texture it with the real picture. It is a pop-up book. It reads as 3D
instantly, it is exactly faithful to the picture because it *is* the picture, and
it runs in milliseconds in the browser.

### How it works

```
picture ─► mask      ─► contour   ─► geometry  ─► panel ─► viewer
            alpha or     marching    extrude      shape    pin to
            flood-fill   squares     + image UVs  name     the picture
```

| Step | What happens |
|---|---|
| Mask | Use the alpha channel if the file has one; otherwise flood-fill the background in from the edges |
| Contour | Marching squares → closed loops → simplify → the largest loop wins |
| Geometry | `ExtrudeGeometry`, UVs projected from image space so the texture lands exactly where the mask was |
| Panel | Aspect, fill and circularity → a plain-English shape name |
| Hand-off | `.mind` + card stored in IndexedDB for the viewer |

### What works today

- Any picture on a phone: clean PNG cutout, white-background photo, or a busy
  photo that falls back to a full rectangular tile.
- A live 3D preview on the upload page — drag to spin.
- Tap the picture to erase a region; **Undo my edits** restores it.
- The viewer loads the saved card and pins it to the picture.

Measured on test images: a green oval on white → *"Tall and rounded"*, 1 : 1.72,
79% solid. A busy gradient photo → *"Wide and rectangular"*, 100% solid. A
composite shape → *"Wide and jagged"*.

### What does not work yet

- **Cutout quality decides everything.** A uniform background gives a clean
  pop-up; a busy one gives a photo tile. Tap-to-cut is a coarse region grab, not
  a brush.
- **Tracking quality is unchecked.** MindAR tracks *texture*, not objects. A flat
  or blurry picture compiles happily and then tracks badly. This is the next
  real risk for a non-technical user.
- **One silhouette only.** Holes and separate pieces are dropped.
- Tall pictures overhang the target (the card is scaled so its longest side is
  one MindAR unit).
- The camera path has not been tested on a real phone — headless browsers cannot
  grant camera permission.

### Next

1. A picture-quality check before compiling ("this one won't track well — try
   one with more detail").
2. Saved cards: shape + editable text alongside the `.mind`.
3. A calm visual mode for the learning use case.

---

## Bahasa Melayu

### Apa itu

Alat berasaskan pelayar yang menukar mana-mana gambar menjadi **kad pop-up** AR.
Anda masukkan gambar; pelayar memotong objek yang kelihatan di dalamnya,
menonjolkan siluet itu menjadi kepingan 3D nipis yang disaluti gambar asal,
kemudian kamera meletakkan kepingan itu di atas gambar fizikal apabila ia
melihatnya.

Tiada apa-apa dimuat naik ke internet. Pemotongan, geometri 3D dan data
penjejakan AR semuanya dikira di dalam peranti.

### Kenapa

Dua matlamat, mengikut urutan:

1. **AR untuk orang yang bukan teknikal.** Buka laman, pilih gambar, halakan
   kamera. Tiada pemasangan aplikasi, tiada akaun, tiada perisian 3D, tiada
   pengurusan fail.
2. **Kemudian: alat pembelajaran untuk kanak-kanak autisme.** Gambar menjadi
   objek yang memberi tindak balas apabila dilihat.

### Keputusan reka bentuk

Dua pendekatan dipertimbangkan:

**A. Pembina aset 3D.** Beri pengguna panel untuk membina objek 3D ringkas,
kemudian lekatkan pada gambar. *Ditolak untuk fasa 1* — pembina 3D ialah alat
profesional. Jika fasa 1 perlu terasa mudah, setiap kawalan tambahan ialah titik
di mana pengguna bukan teknikal tersekat.

**B. Sistem membina semula objek dalam gambar sebagai 3D.** Dikekalkan, tetapi
**bukan** melalui pembinaan semula 3D. Pembinaan semula 3D daripada satu gambar
memerlukan model GPU di pelayan, mengambil masa lebih 20 saat, dan kerap
menghasilkan sesuatu yang tidak menyerupai gambar asal. Untuk kad imbas
kanak-kanak, "kadang-kadang gajah kelihatan seperti kentang cair" ialah
kegagalan, bukan ciri. Ia juga tidak boleh berjalan dalam pelayar.

**Dipilih: penonjolan siluet.** Jejak garis luar yang kelihatan, tonjolkan
menjadi kepingan, saluti dengan gambar sebenar. Ia seperti buku pop-up. Terus
kelihatan 3D, tepat sepenuhnya dengan gambar kerana ia *ialah* gambar itu, dan
berjalan dalam beberapa milisaat di dalam pelayar.

### Cara ia berfungsi

```
gambar ─► topeng   ─► kontur     ─► geometri ─► panel ─► pemapar
          alfa atau   marching      tonjol +     nama     lekat pada
          isian       squares       UV gambar    bentuk   gambar
```

| Langkah | Apa yang berlaku |
|---|---|
| Topeng | Guna saluran alfa jika fail ada; jika tidak, isi latar belakang dari tepi |
| Kontur | Marching squares → gelung tertutup → dipermudah → gelung terbesar dipilih |
| Geometri | `ExtrudeGeometry`, UV dipetakan dari ruang gambar supaya tekstur jatuh tepat di tempat topeng |
| Panel | Nisbah, kepadatan dan kebulatan → nama bentuk dalam bahasa biasa |
| Penyerahan | `.mind` + kad disimpan dalam IndexedDB untuk pemapar |

### Apa yang sudah berfungsi

- Mana-mana gambar di telefon: PNG lutsinar, foto berlatar belakang putih, atau
  foto sibuk yang jatuh balik kepada kepingan segi empat tepat penuh.
- Pratonton 3D langsung di halaman muat naik — seret untuk memutarkan.
- Ketik gambar untuk memadam kawasan; **Undo my edits** memulihkannya.
- Pemapar memuatkan kad yang disimpan dan melekatkannya pada gambar.

Diuji pada gambar ujian: bujur hijau di atas putih → *"Tall and rounded"*,
1 : 1.72, 79% padat. Foto kecerunan yang sibuk → *"Wide and rectangular"*, 100%
padat. Bentuk komposit → *"Wide and jagged"*.

### Apa yang belum berfungsi

- **Kualiti potongan menentukan segalanya.** Latar belakang sekata memberi
  pop-up yang bersih; latar belakang sibuk memberi kepingan gambar. Ketik-untuk-
  potong hanyalah ambilan kawasan kasar, bukan berus.
- **Kualiti penjejakan belum diperiksa.** MindAR menjejak *tekstur*, bukan objek.
  Gambar rata atau kabur akan dikompil dengan jayanya tetapi menjejak dengan
  teruk. Ini risiko sebenar seterusnya bagi pengguna bukan teknikal.
- **Satu siluet sahaja.** Lubang dan kepingan berasingan digugurkan.
- Gambar tinggi terlebih keluar dari sasaran (kad diskalakan supaya sisi
  terpanjang ialah satu unit MindAR).
- Laluan kamera belum diuji pada telefon sebenar — pelayar tanpa paparan tidak
  boleh memberi kebenaran kamera.

### Seterusnya

1. Semakan kualiti gambar sebelum mengompil ("gambar ini tidak akan dijejak
   dengan baik — cuba yang lebih bertekstur").
2. Kad tersimpan: bentuk + teks yang boleh diedit bersama `.mind`.
3. Mod visual tenang untuk kegunaan pembelajaran.
