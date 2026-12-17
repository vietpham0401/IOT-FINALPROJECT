# CẨM NANG LIVE DEMO & KIẾN THỨC PHẢN BIỆN — NHÓM 04 (04-IOT-CT5-ST6)
- **GVHD:** Đinh Công Đoan | **Khoa Đào tạo Tiên tiến — HCM-UTE**
- **Phạm Thế Việt (`24110147` — Trưởng nhóm):** Slide 1 → 8 & Thao tác mô hình phần cứng thật.
- **Doãn Huy (`24110093` — Thành viên):** Slide 9 → 13 & Điều khiển Web PARKGATE + 2 Camera trên màn chiếu.

---

## 1. CHECKLIST 5 PHÚT TRƯỚC KHI DEMO
1. Cắm đủ **2 dây nguồn tách biệt**: USB Laptop → ESP32 và Sạc dự phòng `5V-2A` → cổng `USB5V` đế tím (Jumper vàng ở `5V`).
2. Đóng Serial Monitor trong Arduino IDE → Mở `web-dashboard/index.html` bằng Chrome/Edge → bấm `Kết nối ESP32` (`COM7`).
3. Kiểm tra nút `AI Vision` đã lưu Gemini API Key → Bật Webcam `CAM 01`.
4. Chuẩn bị sẵn: 2 xe mô hình (`51G-888.88` & `59A-678.90`), 1 thẻ trắng chưa đăng ký, 1 Thẻ Cư Dân (`VIP`), 1 Thẻ Khách (`GUEST`), 1 Thẻ Admin (`PCCC`).

## 2. KỊCH BẢN LIVE DEMO 5 MÀN (5–6 PHÚT)
1. **Màn 1 — Cấp thẻ trắng mới lưu Flash NVS:** Việt quẹt thẻ chưa đăng ký → Web tự mở tab `Quản lý thẻ từ` & điền `UID` → Huy gõ tên, biển số, bấm `Lưu cấp thẻ` → ESP32 lưu vào `Preferences` (NVS Flash), mất điện không mất thẻ.
2. **Màn 2 — Luồng Cư Dân (2FA Camera & Anti-Passback):** Việt đưa xe vào IR Vào (`SVN`), giơ biển sai trước `CAM 01` → Huy quét OCR → Việt quẹt Thẻ Cư Dân → Còi hú 4 tiếng, khóa cổng (`ACCESS DENIED`). Đổi đúng biển `51G-888.88` → Quẹt lại → Barie Vào (`P32`) mở `0°` → Đỗ vào Ô S1 (`S1:FULL`). Lấy chính thẻ đó quẹt lại Cổng Vào → Chặn `PASSBACK FRAUD!`.
3. **Màn 3 — Luồng Thẻ Khách 1 lần & VietQR động:** Việt giơ biển `59A-678.90` trước `CAM 01` → Huy quét OCR → Việt quẹt Thẻ Khách → Web tự lưu tạm `59A-678.90` vào Thẻ Khách & mở Barie Vào, bấm giờ (`10s = 1h = 5.000đ`). Đưa xe ra Cổng Ra (`SVP`), `CAM 02` quét `59A-678.90` → Việt quẹt Thẻ Khách → Hiện mã **VietQR** đúng số tiền + biển số → Huy bấm `Xác nhận đã thu` → Barie Ra (`P13`) mở & thẻ khách tự xóa về `THE-KHACH`.
4. **Màn 4 — Đặt giữ chỗ Online đồng bộ LCD thật:** Huy bấm đặt giữ chỗ Ô S2 trên Web (`29A-123.45`) → Việt chỉ xuống LCD thật đã đổi sang `S2:RESV` (`FREE: 0/2`).
5. **Màn 5 — Báo động Đỗ lụi, Anti-Crush & Xả trạm PCCC:** Việt đặt lén xe vào Ô S1 không quẹt thẻ → Sau 4s hú còi `CANH BAO DO LUI!`. Cuối cùng Huy bấm nút đỏ `Xả trạm PCCC` → Cả 2 Barie mở tung thẳng đứng, LCD hiện `EMERGENCY EXIT!`.

## 3. CÁC KIẾN THỨC CỐT LÕI CẦN NHỚ KHI THẦY HỎI
- **Chip RFID:** Mạch đỏ `HW-147C` là chip **NXP PN512 (`VersionReg = 0x82`)**, địa chỉ I2C `0x28`, cần nối `RST -> P33` và ghi `ControlReg (0x0C) = 0x10` (bật `Initiator = 1`).
- **Dual-I2C:** Tách `Wire (P14, P27)` cho RFID và `Wire1 (P25, P26)` cho LCD `1602 (0x27)` chống xung đột Bus.
- **Chống sụt áp Servo:** Diode `SS24` trên đế tím cần nguồn `5V-2A` ngoài ở `USB5V` + khởi động lệch pha `200ms` + tự ngắt `servo.detach()` sau `650ms` (`0mA` khi nghỉ).
- **AI OCR & Fallback:** Ưu tiên **Gemini 2.5 Flash Vision** (`< 1s`, ~99%), mất mạng tự lùi về **Tesseract.js Offline** (cắt khung nét đứt + Auto-Levels + Otsu 4 khung hình).
- **Mở rộng 200 ô đỗ:** Chia cụm 8–10 ô dùng node **ESP32-C3** gửi không dây **ESP-NOW / MQTT** về Gateway trung tâm, giữ nguyên Web & Cloud.
