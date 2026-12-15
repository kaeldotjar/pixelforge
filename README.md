# PixelForge Studio

Offline-first Pixel Art & Animation PWA optimized for **Samsung Galaxy S25 Ultra (S Pen, 120Hz)** and **iPad 9th Generation (Apple Pencil, 3GB RAM)**.

## Quick Start (Local Development)

```powershell
cd C:\Users\kawok\OneDrive\Documentos\pixelforge
npm run dev
```

- Open `http://localhost:5173` on your PC, or open your PC's Wi-Fi IP (`http://<your-ip>:5173`) on your S25 Ultra / iPad on the same network to test live.
- For **100% offline Home Screen PWA installation** on iPadOS Safari and Android Chrome (which require `HTTPS`), deploy the `dist/` folder (`npm run build`) to **GitHub Pages**, **Cloudflare Pages**, or **Vercel**.

## Stylus & Touch Controls

- **S Pen / Apple Pencil**: Draws clean 1-bit pixel strokes immediately with palm rejection.
- **S Pen Side Barrel Button**: Activates Quick Eyedropper (or Quick Eraser — configurable in *Stylus, Touch & Grids*).
- **1 Finger (Pen Mode)**: Pans canvas; **stationary hold (380ms)** activates Quick Eyedropper loupe.
- **2 Fingers**: Pinch-to-zoom & pan; **2-finger tap = Undo**.
- **3-Finger Tap**: **Redo**.
- **Finger Draw Mode**: Toggleable in the top bar; includes **Offset Virtual Cursor** so your fingertip never covers the active pixel.
