use super::{CAPTURE_WITH, Capture, MOCK_FRAME};
use std::{env, ptr::null_mut};
use tauri::Monitor;
use windows_sys::Win32::Graphics::Gdi::{
    BITMAPINFO, BITMAPINFOHEADER, BitBlt, CAPTUREBLT, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject,
    GetDC, GetDIBits, ReleaseDC, SRCCOPY, SelectObject,
};

pub(super) async fn capture(monitor: Option<&Monitor>) -> Result<Capture, String> {
    if env::var_os(CAPTURE_WITH).is_some_and(|tool| tool == "mock") {
        return Ok(Capture { png: MOCK_FRAME.to_vec(), every_monitor: false });
    }
    let monitor = monitor.ok_or("Windows could not find a monitor to capture.")?;
    let (at, size) = (*monitor.position(), *monitor.size());
    let png = tokio::task::spawn_blocking(move || {
        let pixels = read_screen(at.x, at.y, size.width, size.height)?;
        encode(pixels, size.width, size.height).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Capture { png, every_monitor: false })
}

fn read_screen(x: i32, y: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let bytes = width.checked_mul(height).and_then(|n| n.checked_mul(4)).filter(|&n| n > 0).ok_or("Invalid Windows display size.")?;
    let mut pixels = vec![0; bytes as usize];
    let (w, h) = (width as i32, height as i32);
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: all GDI handles stay on this thread. Restore the original selection before
    // reading or deleting the bitmap. Each top-down row fits exactly width * 4 bytes.
    let copied = unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("Windows could not access the desktop.".into());
        }
        let dc = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let mut copied = false;
        if !dc.is_null() && !bitmap.is_null() {
            let previous = SelectObject(dc, bitmap);
            if !previous.is_null() {
                let ok = BitBlt(dc, 0, 0, w, h, screen, x, y, SRCCOPY | CAPTUREBLT);
                SelectObject(dc, previous);
                copied = ok != 0 && GetDIBits(dc, bitmap, 0, height, pixels.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS) == h;
            }
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        if !dc.is_null() {
            DeleteDC(dc);
        }
        ReleaseDC(null_mut(), screen);
        copied
    };
    if !copied {
        return Err("Windows could not capture this display.".into());
    }
    Ok(pixels)
}

fn encode(mut pixels: Vec<u8>, width: u32, height: u32) -> Result<Vec<u8>, png::EncodingError> {
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_compression(png::Compression::Fast);
    encoder.write_header()?.write_image_data(&pixels)?;
    Ok(bytes)
}

#[test]
fn gdi_pixels_become_opaque_rgba_in_the_png() {
    let png = encode(vec![1, 2, 3, 0], 1, 1).unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
    let mut pixel = [0; 4];
    reader.next_frame(&mut pixel).unwrap();
    assert_eq!(pixel, [3, 2, 1, 255]);
}
