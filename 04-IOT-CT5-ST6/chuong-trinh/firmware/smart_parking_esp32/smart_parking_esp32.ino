/**
 * ============================================================================
 * ĐỒ ÁN CUỐI KỲ: INTRODUCTION TO IOT
 * Đề tài: IoT-Based Smart Vehicle Parking System using RFID & Phone Camera ALPR
 * Phiên bản FULL 6 TÍNH NĂNG THỰC TẾ (Enterprise Edition)
 * ============================================================================
 *
 * SƠ ĐỒ CHÂN CHUẨN (100% SƯỜN BÊN PHẢI ĐẾ TÍM ESP32-WROOM-38P):
 * - P13 (GPIO 13) : Servo SG90 #1 - Thanh chắn Barie CỔNG VÀO
 * - P12 (GPIO 12) : Còi báo Buzzer (+) [Chân (-) cắm vào Đen G]
 * - P14 (GPIO 14) : Đầu đọc thẻ RFID/NFC (0x28) - chân SDA
 * - P27 (GPIO 27) : Đầu đọc thẻ RFID/NFC (0x28) - chân SCL
 * - P26 (GPIO 26) : Màn hình LCD 1602 I2C (0x27) - chân SCL
 * - P25 (GPIO 25) : Màn hình LCD 1602 I2C (0x27) - chân SDA
 * - P33 (GPIO 33) : Đầu đọc thẻ RFID/NFC (0x28) - chân RST
 * - P32 (GPIO 32) : Servo SG90 #2 - Thanh chắn Barie CỔNG RA
 * - P35 (GPIO 35) : Cảm biến hồng ngoại LM393 #1 - Ô Đỗ Xe S1
 * - P34 (GPIO 34) : Cảm biến hồng ngoại LM393 #2 - Ô Đỗ Xe S2
 * - SVN (GPIO 39) : Cảm biến hồng ngoại LM393 #3 - Làn Cổng Vào
 * - SVP (GPIO 36) : Cảm biến hồng ngoại LM393 #4 - Làn Cổng Ra
 *
 * 6 TÍNH NĂNG GIẢI QUYẾT BÀI TOÁN THỰC TẾ TÍCH HỢP SẴN:
 * 1. Anti-Passback (Chống quay vòng thẻ) + Xác thực kép 2FA (RFID + Camera Biển
 * Số)
 * 2. Tính phí đỗ xe theo thời gian & Chờ thanh toán mã QR động (VietQR) tại
 * Cổng Ra
 * 3. Đặt trước chỗ đỗ Online (Slot Reservation hiển thị trực tiếp S1:RESV lên
 * LCD)
 * 4. Phát hiện xe bám đuôi vượt trạm / đỗ lụi không quẹt thẻ (Tailgating Alarm)
 * 5. Chống sập Barie trúng xe (Anti-Crush) & Cảnh báo xe chết máy chắn cổng
 * (>8s)
 * 6. Chế độ Khẩn cấp PCCC (Emergency Evacuation: Mở tung 2 cổng + Còi hú thoát
 * hiểm)
 * + Lưu trữ danh sách thẻ vĩnh viễn vào bộ nhớ Flash NVS (Preferences) của
 * ESP32!
 */

#include "soc/rtc_cntl_reg.h"
#include "soc/soc.h"
#include <ESP32Servo.h>
#include <HTTPClient.h>
#include <MFRC522_I2C.h>
#include <Preferences.h>
#include <WiFi.h>
#include <Wire.h>

// ===================== 1. CẤU HÌNH WI-FI & FIREBASE CLOUD ===================
const char *WIFI_SSID = "YOUR_WIFI_SSID";
const char *WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const String FIREBASE_HOST = "https://YOUR_PROJECT_ID.firebasedatabase.app";
const String FIREBASE_AUTH = "";

// ===================== 2. ĐỊNH NGHĨA CHÂN PHẦN CỨNG =========================
#define SERVO_IN_PIN 32   // Đã đảo sang P32 theo vị trí Cổng Vào thực tế trên mô hình
#define BUZZER_PIN 12
#define RFID_SDA_PIN 14
#define RFID_SCL_PIN 27
#define LCD_SCL_PIN 26
#define LCD_SDA_PIN 25
#define RFID_RST_PIN 33
#define SERVO_OUT_PIN 13  // Đã đảo sang P13 theo vị trí Cổng Ra thực tế trên mô hình

#define IR_SLOT1_PIN 35
#define IR_SLOT2_PIN 34
#define IR_GATE_IN_PIN 39
#define IR_GATE_OUT_PIN 36

#define FEE_PER_HOUR                                                           \
  5000 // 5.000 VNĐ / giờ (Demo: 10 giây thực tế = 1 giờ đỗ xe)
#define MAX_CARDS 12

// Góc ĐÓNG / MỞ cho 2 động cơ Servo (Đã đảo chiều cho thanh chắn lắp ngược: ĐÓNG=90°, MỞ=0°)
#define SERVO_IN_CLOSE 90
#define SERVO_IN_OPEN 0
#define SERVO_OUT_CLOSE 90
#define SERVO_OUT_OPEN 0

// ===================== 3. CẤU TRÚC LƯU TRỮ THẺ (FLASH NVS + CLOUD) ==========
// role: "VIP" (Vé tháng miễn phí), "GUEST" (Vé lượt tính phí VietQR), "ADMIN"
// (Thẻ Bảo vệ/PCCC)
struct CardRecord {
  String uid;
  String owner;
  String plate;
  String role;
  bool isParked;
  unsigned long checkInMs;
};

CardRecord cards[MAX_CARDS];
int cardCount = 0;
Preferences prefs;

MFRC522_I2C mfrc522(0x28, RFID_RST_PIN);
Servo servoIn;
Servo servoOut;

// ===================== 4. BIẾN TRẠNG THÁI TOÀN HỆ THỐNG =====================
bool s1Full = false, s2Full = false;
bool carAtInGate = false, carAtOutGate = false;

String slot1ReservedPlate = "";
String slot2ReservedPlate = "";
unsigned long slot1ResExpireMs = 0;
unsigned long slot2ResExpireMs = 0;

bool gateInOpen = false, gateOutOpen = false;
unsigned long gateInTimer = 0, gateOutTimer = 0;
unsigned long servoInDetachMs = 0, servoOutDetachMs = 0;

// Điều khiển Servo an toàn: tự động ngắt xung PWM sau 650ms khi đã quay tới góc -> 0mA lúc đứng yên, hết sột soạt & hết sụt áp!
void moveServoIn(int angle) {
  if (!servoIn.attached()) {
    servoIn.setPeriodHertz(50);
    servoIn.attach(SERVO_IN_PIN, 500, 2400);
  }
  servoIn.write(angle);
  servoInDetachMs = millis() + 650;
}

void moveServoOut(int angle) {
  if (!servoOut.attached()) {
    servoOut.setPeriodHertz(50);
    servoOut.attach(SERVO_OUT_PIN, 500, 2400);
  }
  servoOut.write(angle);
  servoOutDetachMs = millis() + 650;
}

bool emergencyMode = false;
unsigned long emergencyBlinkMs = 0;
bool emergencyBlinkState = false;

// Biến theo dõi xe đỗ lụi (Tailgating) & kẹt cổng (Gate Jam)
int authorizedCarsInside = 0;
unsigned long tailgateStartMs = 0;
bool tailgateAlarmActive = false;

unsigned long gateInBlockStartMs = 0;
unsigned long gateOutBlockStartMs = 0;
bool gateJamAlarmActive = false;

// Biến phục vụ Xác thực 2FA Camera & Thanh toán QR lúc ra
bool requireCamera2FA = true; // Mặc định BẬT: Cư dân khớp biển số mới mở, Khách tự lưu biển số 1 lần lúc vào!
bool waitingCameraVerify = false;
bool waitingQrPayment = false;
int pendingCardIdx = -1;
String pendingDir = "IN";
long pendingFee = 0;
unsigned long pendingActionStartMs = 0;

unsigned long lastTelemetryMs = 0;
unsigned long lastFirebaseSyncMs = 0;
String lastLcdLine1 = "", lastLcdLine2 = "";

// ===================== 5. ĐIỀU KHIỂN MÀN HÌNH LCD 1602 (WIRE1: P25, P26) ====
void lcdExpWrite(uint8_t d) {
  Wire1.beginTransmission(0x27);
  Wire1.write(d | 0x08);
  Wire1.endTransmission();
}
void lcdPulse(uint8_t d) {
  lcdExpWrite(d | 0x04);
  delayMicroseconds(2);
  lcdExpWrite(d & ~0x04);
  delayMicroseconds(50);
}
void lcdSend(uint8_t v, uint8_t mode) {
  lcdPulse((v & 0xF0) | mode);
  lcdPulse(((v << 4) & 0xF0) | mode);
}
void lcdCmd(uint8_t c) {
  lcdSend(c, 0);
  if (c <= 0x02)
    delay(2);
}
void lcdInit() {
  Wire1.begin(LCD_SDA_PIN, LCD_SCL_PIN, 100000);
  delay(50);
  lcdExpWrite(0);
  delay(20);
  lcdPulse(0x30);
  delay(5);
  lcdPulse(0x30);
  delay(5);
  lcdPulse(0x30);
  delay(1);
  lcdPulse(0x20);
  lcdCmd(0x28);
  lcdCmd(0x0C);
  lcdCmd(0x06);
  lcdCmd(0x01);
}
void lcdShow(const String &l1, const String &l2, bool force = false) {
  String p1 = l1.substring(0, 16);
  while (p1.length() < 16)
    p1 += " ";
  String p2 = l2.substring(0, 16);
  while (p2.length() < 16)
    p2 += " ";
  if (!force && p1 == lastLcdLine1 && p2 == lastLcdLine2)
    return;
  lastLcdLine1 = p1;
  lastLcdLine2 = p2;
  lcdCmd(0x80);
  for (int i = 0; i < 16; i++)
    lcdSend((uint8_t)p1[i], 1);
  lcdCmd(0xC0);
  for (int i = 0; i < 16; i++)
    lcdSend((uint8_t)p2[i], 1);
}

void beep(int times, int ms) {
  for (int i = 0; i < times; i++) {
    digitalWrite(BUZZER_PIN, HIGH);
    delay(ms);
    digitalWrite(BUZZER_PIN, LOW);
    if (i < times - 1)
      delay(70);
  }
}

// ===================== 6. QUẢN LÝ BỘ NHỚ FLASH VĨNH VIỄN (NVS PREFERENCES) ==
void saveCardsToFlash() {
  prefs.begin("parking_db", false);
  prefs.putInt("count", cardCount);
  for (int i = 0; i < cardCount; i++) {
    String prefix = "c" + String(i) + "_";
    prefs.putString((prefix + "u").c_str(), cards[i].uid);
    prefs.putString((prefix + "o").c_str(), cards[i].owner);
    prefs.putString((prefix + "p").c_str(), cards[i].plate);
    prefs.putString((prefix + "r").c_str(), cards[i].role);
  }
  prefs.end();
}

void loadCardsFromFlash() {
  prefs.begin("parking_db", true);
  cardCount = prefs.getInt("count", 0);
  if (cardCount > MAX_CARDS)
    cardCount = MAX_CARDS;
  for (int i = 0; i < cardCount; i++) {
    String prefix = "c" + String(i) + "_";
    cards[i].uid = prefs.getString((prefix + "u").c_str(), "");
    cards[i].owner = prefs.getString((prefix + "o").c_str(), "Chu xe");
    cards[i].plate = prefs.getString((prefix + "p").c_str(), "29A-123.45");
    cards[i].role = prefs.getString((prefix + "r").c_str(), "VIP");
    cards[i].isParked = false;
    cards[i].checkInMs = 0;
  }
  prefs.end();

  // Nếu lần đầu nạp chưa có thẻ nào, tạo sẵn 2 thẻ mẫu
  if (cardCount == 0) {
    cards[0] = {"01 02 03 04", "Nguyen Van A", "29A-123.45", "VIP", false, 0};
    cards[1] = {"11 22 33 44", "Tran Thi B", "30F-678.90", "GUEST", false, 0};
    cardCount = 2;
    saveCardsToFlash();
  }
}

void sendCardsListOverSerial() {
  for (int i = 0; i < cardCount; i++) {
    Serial.printf("@CARD:{\"uid\":\"%s\",\"owner\":\"%s\",\"plate\":\"%s\","
                  "\"role\":\"%s\",\"parked\":%d}\n",
                  cards[i].uid.c_str(), cards[i].owner.c_str(),
                  cards[i].plate.c_str(), cards[i].role.c_str(),
                  cards[i].isParked ? 1 : 0);
  }
}

int findCardByUid(const String &uid) {
  for (int i = 0; i < cardCount; i++) {
    if (cards[i].uid.equalsIgnoreCase(uid))
      return i;
  }
  return -1;
}

// ===================== 7. TÍNH SỐ CHỖ TRỐNG & MÀN HÌNH CHÍNH ================
int calcEffectiveFreeSlots() {
  int freeCnt = 0;
  if (!s1Full && slot1ReservedPlate.length() == 0)
    freeCnt++;
  if (!s2Full && slot2ReservedPlate.length() == 0)
    freeCnt++;
  return freeCnt;
}

void refreshDefaultLcd() {
  if (emergencyMode) {
    lcdShow("EMERGENCY EXIT!", "OPEN ALL GATES!");
    return;
  }
  if (waitingCameraVerify && pendingCardIdx >= 0) {
    lcdShow("WAIT CAMERA 2FA", cards[pendingCardIdx].plate);
    return;
  }
  if (waitingQrPayment && pendingCardIdx >= 0) {
    lcdShow("SCAN QR TO PAY:", String(pendingFee) + " VND");
    return;
  }
  if (tailgateAlarmActive) {
    lcdShow("CANH BAO DO LUI!", "CHUA QUET THE!");
    return;
  }
  if (gateJamAlarmActive) {
    lcdShow("CANH BAO UN TAC!", "XE CHAN CONG!");
    return;
  }

  int freeCnt = calcEffectiveFreeSlots();
  String s1Txt =
      s1Full ? "FULL" : (slot1ReservedPlate.length() > 0 ? "RESV" : "FREE");
  String s2Txt =
      s2Full ? "FULL" : (slot2ReservedPlate.length() > 0 ? "RESV" : "FREE");

  String l1 = "FREE:" + String(freeCnt) + "/2 I:" + (carAtInGate ? "X" : "O") +
              " O:" + (carAtOutGate ? "X" : "O");
  String l2 = "S1:" + s1Txt + "  S2:" + s2Txt;
  lcdShow(l1, l2);
}

// ===================== 8. MỞ / ĐÓNG 2 CỔNG BARIE ============================
void triggerOpenGateIn(const String &plate) {
  moveServoIn(SERVO_IN_OPEN);
  gateInOpen = true;
  gateInTimer = millis();
  beep(1, 100);
  lcdShow("WELCOME! -> IN", plate, true);
}

void triggerOpenGateOut(const String &plate) {
  moveServoOut(SERVO_OUT_OPEN);
  gateOutOpen = true;
  gateOutTimer = millis();
  beep(1, 100);
  lcdShow("GOODBYE! -> OUT", plate, true);
}

void setEmergencyEvacuation(bool active) {
  emergencyMode = active;
  waitingCameraVerify = false;
  waitingQrPayment = false;
  if (active) {
    moveServoIn(SERVO_IN_OPEN);
    delay(200); // Giãn cách 200ms giảm 50% đỉnh dòng khởi động chống sụt áp ESP32
    moveServoOut(SERVO_OUT_OPEN);
    gateInOpen = true;
    gateOutOpen = true;
    beep(3, 200);
    Serial.println("@EVENT:{\"type\":\"EMERGENCY\",\"active\":1}");
  } else {
    moveServoIn(SERVO_IN_CLOSE);
    delay(200);
    moveServoOut(SERVO_OUT_CLOSE);
    gateInOpen = false;
    gateOutOpen = false;
    beep(1, 100);
    Serial.println("@EVENT:{\"type\":\"EMERGENCY\",\"active\":0}");
  }
  refreshDefaultLcd();
}

// ===================== 9. HOÀN TẤT CHO XE VÀO / RA SAU KHI XÁC THỰC =========
void completeAuthorizedEntry(int idx) {
  cards[idx].isParked = true;
  cards[idx].checkInMs = millis();
  authorizedCarsInside++;

  // Nếu xe này đã đặt chỗ trước thì giải phóng cờ đặt chỗ để xe đỗ vào
  if (slot1ReservedPlate.equalsIgnoreCase(cards[idx].plate))
    slot1ReservedPlate = "";
  if (slot2ReservedPlate.equalsIgnoreCase(cards[idx].plate))
    slot2ReservedPlate = "";

  triggerOpenGateIn(cards[idx].plate);
  Serial.printf("@EVENT:{\"type\":\"ENTRY_OK\",\"uid\":\"%s\",\"owner\":\"%s\","
                "\"plate\":\"%s\",\"role\":\"%s\"}\n",
                cards[idx].uid.c_str(), cards[idx].owner.c_str(),
                cards[idx].plate.c_str(), cards[idx].role.c_str());
}

void completeAuthorizedExit(int idx, long paidFee) {
  cards[idx].isParked = false;
  cards[idx].checkInMs = 0;
  if (authorizedCarsInside > 0)
    authorizedCarsInside--;

  String exitedPlate = cards[idx].plate;
  triggerOpenGateOut(exitedPlate);
  Serial.printf("@EVENT:{\"type\":\"EXIT_OK\",\"uid\":\"%s\",\"owner\":\"%s\","
                "\"plate\":\"%s\",\"role\":\"%s\",\"fee\":%ld}\n",
                cards[idx].uid.c_str(), cards[idx].owner.c_str(),
                exitedPlate.c_str(), cards[idx].role.c_str(), paidFee);

  // Nếu là Thẻ Khách Vãng Lai (GUEST) -> Sau khi xe ra trả biển số về trạng
  // thái trống để tái sử dụng cho khách tiếp theo!
  if (cards[idx].role == "GUEST") {
    cards[idx].plate = "THE-KHACH";
    saveCardsToFlash();
    sendCardsListOverSerial();
  }
}

// ===================== 10. XỬ LÝ KHI QUẸT THẺ RFID ==========================
void processCardSwipe(const String &uidStr) {
  int idx = findCardByUid(uidStr);

  // 1. Thẻ chưa đăng ký trong hệ thống -> Báo từ chối & Gửi UID lên Web để cấp
  // thẻ mới cực nhanh!
  if (idx == -1) {
    beep(3, 140);
    lcdShow("UNREGISTERED!", uidStr, true);
    Serial.printf("@EVENT:{\"type\":\"UNKNOWN_CARD\",\"uid\":\"%s\"}\n",
                  uidStr.c_str());
    delay(1500);
    refreshDefaultLcd();
    return;
  }

  CardRecord &c = cards[idx];

  // 2. Nếu là Thẻ Quản Lý Bảo Vệ / PCCC (ADMIN) -> Bật/Tắt chế độ Xả Trạm Khẩn
  // Cấp!
  if (c.role == "ADMIN") {
    setEmergencyEvacuation(!emergencyMode);
    return;
  }

  if (emergencyMode) {
    beep(2, 150);
    lcdShow("EMERGENCY MODE!", "NO NEW ENTRY!", true);
    delay(1200);
    refreshDefaultLcd();
    return;
  }

  // 3. Phân tích hướng Vào hay Ra & Kiểm tra chống quay vòng thẻ
  // (Anti-Passback!)
  bool wantsExit = c.isParked;
  if (carAtInGate && !carAtOutGate) {
    if (c.isParked) {
      // Thẻ đang ở trong bãi mà lại đem ra Cổng Vào quẹt tiếp -> Gian lận
      // Passback!
      beep(4, 150);
      lcdShow("PASSBACK FRAUD!", "Card Inside Lot", true);
      Serial.printf(
          "@EVENT:{\"type\":\"FRAUD_PASSBACK\",\"uid\":\"%s\",\"plate\":\"%s\","
          "\"msg\":\"The dang o trong bai nhung quet tai Cong Vao!\"}\n",
          c.uid.c_str(), c.plate.c_str());
      delay(1800);
      refreshDefaultLcd();
      return;
    }
    wantsExit = false;
  } else if (carAtOutGate && !carAtInGate) {
    if (!c.isParked) {
      // Thẻ chưa từng quẹt Vào mà đem ra Cổng Ra quẹt -> Gian lận!
      beep(4, 150);
      lcdShow("NOT CHECKED IN!", c.plate, true);
      Serial.printf(
          "@EVENT:{\"type\":\"FRAUD_PASSBACK\",\"uid\":\"%s\",\"plate\":\"%s\","
          "\"msg\":\"The chua Check-in nhung quet tai Cong Ra!\"}\n",
          c.uid.c_str(), c.plate.c_str());
      delay(1800);
      refreshDefaultLcd();
      return;
    }
    wantsExit = true;
  }

  // 4. Xử lý luồng XE ĐI VÀO
  if (!wantsExit) {
    bool hasOwnReservation = slot1ReservedPlate.equalsIgnoreCase(c.plate) ||
                             slot2ReservedPlate.equalsIgnoreCase(c.plate);
    int freeCnt = calcEffectiveFreeSlots();

    if (!hasOwnReservation && freeCnt <= 0) {
      beep(3, 180);
      lcdShow("PARKING FULL!", "Or Reserved!", true);
      Serial.printf(
          "@EVENT:{\"type\":\"DENIED_FULL\",\"uid\":\"%s\",\"plate\":\"%s\"}\n",
          c.uid.c_str(), c.plate.c_str());
      delay(1600);
      refreshDefaultLcd();
      return;
    }

    // LUỒNG CHUNG CƯ:
    // - Thẻ Khách (GUEST): Luôn tự động gọi Camera chụp & nhận diện biển số lúc
    // vào để gắn tạm vào thẻ và bắt đầu tính tiền!
    // - Thẻ Cư Dân (VIP): Đã đăng ký biển số cố định trước -> tự quẹt mở cổng
    // ngay (hoặc đối chiếu 2FA nếu có bật).
    if (c.role == "GUEST") {
      pendingCardIdx = idx;
      pendingDir = "IN";
      waitingCameraVerify = true;
      pendingActionStartMs = millis();
      beep(1, 70);
      lcdShow("KHACH VAO BAI", "Quet Bien So...", true);
      Serial.printf("@EVENT:{\"type\":\"GUEST_CAPTURE_IN\",\"uid\":\"%s\","
                    "\"owner\":\"%s\",\"role\":\"GUEST\",\"dir\":\"IN\"}\n",
                    c.uid.c_str(), c.owner.c_str());
    } else if (requireCamera2FA) {
      pendingCardIdx = idx;
      pendingDir = "IN";
      waitingCameraVerify = true;
      pendingActionStartMs = millis();
      beep(1, 70);
      refreshDefaultLcd();
      Serial.printf("@EVENT:{\"type\":\"WAIT_CAM\",\"uid\":\"%s\",\"owner\":\"%"
                    "s\",\"plate\":\"%s\",\"role\":\"%s\",\"dir\":\"IN\"}\n",
                    c.uid.c_str(), c.owner.c_str(), c.plate.c_str(),
                    c.role.c_str());
    } else {
      completeAuthorizedEntry(idx);
    }
  }
  // 5. Xử lý luồng XE ĐI RA (Tính phí đỗ xe tự động!)
  else {
    unsigned long parkedSec = (millis() - c.checkInMs) / 1000;
    long hoursSim =
        (parkedSec / 10) + 1; // Demo: mỗi 10 giây thực tế = 1 giờ gửi xe
    long fee = (c.role == "VIP") ? 0 : (hoursSim * FEE_PER_HOUR);

    pendingCardIdx = idx;
    pendingDir = "OUT";
    pendingFee = fee;
    pendingActionStartMs = millis();

    if (requireCamera2FA) {
      waitingCameraVerify = true;
      beep(1, 70);
      refreshDefaultLcd();
      Serial.printf("@EVENT:{\"type\":\"WAIT_CAM\",\"uid\":\"%s\",\"owner\":\"%"
                    "s\",\"plate\":\"%s\",\"role\":\"%s\",\"dir\":\"OUT\","
                    "\"fee\":%ld,\"sec\":%lu}\n",
                    c.uid.c_str(), c.owner.c_str(), c.plate.c_str(),
                    c.role.c_str(), fee, parkedSec);
    } else if (fee > 0) {
      // Vé lượt (GUEST) -> Yêu cầu quét mã VietQR thanh toán trước khi mở Barie
      // Ra!
      waitingQrPayment = true;
      beep(2, 80);
      refreshDefaultLcd();
      Serial.printf(
          "@EVENT:{\"type\":\"WAIT_PAYMENT\",\"uid\":\"%s\",\"owner\":\"%s\","
          "\"plate\":\"%s\",\"fee\":%ld,\"sec\":%lu}\n",
          c.uid.c_str(), c.owner.c_str(), c.plate.c_str(), fee, parkedSec);
    } else {
      completeAuthorizedExit(idx, 0);
    }
  }
}

// ===================== 11. NHẬN LỆNH TỪ WEB DASHBOARD (USB SERIAL / CLOUD) ==
void executeCommand(String cmdLine) {
  cmdLine.trim();
  if (!cmdLine.startsWith("@CMD:"))
    return;
  String body = cmdLine.substring(5);

  if (body.startsWith("ADD_CARD|")) {
    // Format: ADD_CARD|UID|OWNER|PLATE|ROLE
    int p1 = body.indexOf('|');
    int p2 = body.indexOf('|', p1 + 1);
    int p3 = body.indexOf('|', p2 + 1);
    int p4 = body.indexOf('|', p3 + 1);
    if (p1 > 0 && p2 > p1 && p3 > p2 && p4 > p3) {
      String u = body.substring(p1 + 1, p2);
      u.trim();
      u.toUpperCase();
      String o = body.substring(p2 + 1, p3);
      String pl = body.substring(p3 + 1, p4);
      pl.trim();
      pl.toUpperCase();
      String r = body.substring(p4 + 1);
      r.trim();

      int existing = findCardByUid(u);
      if (existing >= 0) {
        cards[existing].owner = o;
        cards[existing].plate = pl;
        cards[existing].role = r;
      } else if (cardCount < MAX_CARDS) {
        cards[cardCount++] = {u, o, pl, r, false, 0};
      }
      saveCardsToFlash();
      beep(2, 60);
      lcdShow("DA LUU THE MOI!", pl, true);
      sendCardsListOverSerial();
      delay(1000);
      refreshDefaultLcd();
    }
  } else if (body.startsWith("DEL_CARD|")) {
    String u = body.substring(9);
    u.trim();
    int idx = findCardByUid(u);
    if (idx >= 0) {
      if (cards[idx].isParked && authorizedCarsInside > 0)
        authorizedCarsInside--;
      for (int i = idx; i < cardCount - 1; i++)
        cards[i] = cards[i + 1];
      cardCount--;
      saveCardsToFlash();
      sendCardsListOverSerial();
    }
  } else if (body == "SYNC_CARDS") {
    sendCardsListOverSerial();
  } else if (body.startsWith("SET_2FA|")) {
    requireCamera2FA = (body.substring(8).toInt() == 1);
    beep(1, 50);
  } else if (body.startsWith("GUEST_PLATE_OK|")) {
    // Web đã dùng Camera OCR đọc xong biển số xe khách lúc vào -> gắn tạm vào
    // Thẻ Khách & mở Barie Vào!
    String detectedPlate = body.substring(15);
    detectedPlate.trim();
    detectedPlate.toUpperCase();
    if (detectedPlate.length() < 3)
      detectedPlate = "KHACH-AUTO";
    if (waitingCameraVerify && pendingCardIdx >= 0 && pendingDir == "IN") {
      waitingCameraVerify = false;
      cards[pendingCardIdx].plate = detectedPlate;
      saveCardsToFlash();
      sendCardsListOverSerial();
      completeAuthorizedEntry(pendingCardIdx);
    }
  } else if (body.startsWith("CAM_VERIFIED|")) {
    bool matched = (body.substring(13).toInt() == 1);
    if (waitingCameraVerify && pendingCardIdx >= 0) {
      waitingCameraVerify = false;
      if (matched) {
        if (pendingDir == "IN") {
          completeAuthorizedEntry(pendingCardIdx);
        } else {
          if (pendingFee > 0) {
            waitingQrPayment = true;
            beep(2, 80);
            refreshDefaultLcd();
            unsigned long parkedSec =
                (millis() - cards[pendingCardIdx].checkInMs) / 1000;
            Serial.printf(
                "@EVENT:{\"type\":\"WAIT_PAYMENT\",\"uid\":\"%s\",\"owner\":\"%"
                "s\",\"plate\":\"%s\",\"fee\":%ld,\"sec\":%lu}\n",
                cards[pendingCardIdx].uid.c_str(),
                cards[pendingCardIdx].owner.c_str(),
                cards[pendingCardIdx].plate.c_str(), pendingFee, parkedSec);
          } else {
            completeAuthorizedExit(pendingCardIdx, 0);
          }
        }
      } else {
        beep(4, 180);
        lcdShow("SAI BIEN SO XE!", "ACCESS DENIED!", true);
        delay(2000);
        refreshDefaultLcd();
      }
    }
  } else if (body == "PAY_OK") {
    if (waitingQrPayment && pendingCardIdx >= 0) {
      waitingQrPayment = false;
      completeAuthorizedExit(pendingCardIdx, pendingFee);
    }
  } else if (body.startsWith("RESERVE|")) {
    // Format: RESERVE|1|29A-123.45 (hoặc rỗng để hủy)
    int p1 = body.indexOf('|');
    int p2 = body.indexOf('|', p1 + 1);
    int slotNum = body.substring(p1 + 1, p2).toInt();
    String plate = body.substring(p2 + 1);
    plate.trim();
    plate.toUpperCase();
    if (slotNum == 1) {
      slot1ReservedPlate = plate;
      slot1ResExpireMs = millis() + 180000UL; // Giữ chỗ 3 phút
    } else if (slotNum == 2) {
      slot2ReservedPlate = plate;
      slot2ResExpireMs = millis() + 180000UL;
    }
    beep(1, 80);
    refreshDefaultLcd();
  } else if (body.startsWith("EMERGENCY|")) {
    setEmergencyEvacuation(body.substring(10).toInt() == 1);
  } else if (body.startsWith("GATE_IN|")) {
    bool open = (body.substring(8).toInt() == 1);
    moveServoIn(open ? SERVO_IN_OPEN : SERVO_IN_CLOSE);
    gateInOpen = open;
    if (open)
      gateInTimer = millis();
  } else if (body.startsWith("GATE_OUT|")) {
    bool open = (body.substring(9).toInt() == 1);
    moveServoOut(open ? SERVO_OUT_OPEN : SERVO_OUT_CLOSE);
    gateOutOpen = open;
    if (open)
      gateOutTimer = millis();
  }
}

// ===================== 12. ĐỒNG BỘ TELEMETRY LÊN WEB & FIREBASE =============
void sendSerialTelemetry() {
  Serial.printf(
      "@JSON:{\"s1\":%d,\"s2\":%d,\"inIR\":%d,\"outIR\":%d,\"gIn\":%d,\"gOut\":"
      "%d,\"res1\":\"%s\",\"res2\":\"%s\",\"emg\":%d,\"tailgate\":%d,\"jam\":%"
      "d,\"authCnt\":%d,\"free\":%d,\"cam2fa\":%d}\n",
      s1Full ? 1 : 0, s2Full ? 1 : 0, carAtInGate ? 1 : 0, carAtOutGate ? 1 : 0,
      gateInOpen ? 1 : 0, gateOutOpen ? 1 : 0, slot1ReservedPlate.c_str(),
      slot2ReservedPlate.c_str(), emergencyMode ? 1 : 0,
      tailgateAlarmActive ? 1 : 0, gateJamAlarmActive ? 1 : 0,
      authorizedCarsInside, calcEffectiveFreeSlots(), requireCamera2FA ? 1 : 0);
}

void syncToFirebaseCloud() {
  if (WiFi.status() != WL_CONNECTED ||
      FIREBASE_HOST.indexOf("YOUR_PROJECT_ID") != -1)
    return;
  HTTPClient http;
  String url = FIREBASE_HOST + "/parking/status.json";
  if (FIREBASE_AUTH.length() > 0)
    url += "?auth=" + FIREBASE_AUTH;

  String payload = "{";
  payload += "\"totalSlots\":2,";
  payload += "\"availableSlots\":" + String(calcEffectiveFreeSlots()) + ",";
  payload += "\"gateInOpen\":" + String(gateInOpen ? "true" : "false") + ",";
  payload += "\"gateOutOpen\":" + String(gateOutOpen ? "true" : "false") + ",";
  payload += "\"emergency\":" + String(emergencyMode ? "true" : "false") + ",";
  payload +=
      "\"tailgateAlarm\":" + String(tailgateAlarmActive ? "true" : "false") +
      ",";
  payload +=
      "\"gateJamAlarm\":" + String(gateJamAlarmActive ? "true" : "false") + ",";
  payload += "\"slots\":{\"slot1\":" + String(s1Full ? "true" : "false") +
             ",\"slot2\":" + String(s2Full ? "true" : "false") + "},";
  payload += "\"reserved\":{\"slot1\":\"" + slot1ReservedPlate +
             "\",\"slot2\":\"" + slot2ReservedPlate + "\"}";
  payload += "}";

  http.begin(url);
  http.addHeader("Content-Type", "application/json");
  http.PUT(payload);
  http.end();
}

// ===================== 13. SETUP & VÒNG LẶP CHÍNH ===========================
void setup() {
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0); // Tắt ngắt Brownout quá nhạy khi Servo khởi động
  Serial.begin(115200);
  Serial.setTimeout(30); // Không để readStringUntil làm đơ vòng lặp
  delay(400);

  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);

  pinMode(IR_SLOT1_PIN, INPUT);
  pinMode(IR_SLOT2_PIN, INPUT);
  pinMode(IR_GATE_IN_PIN, INPUT);
  pinMode(IR_GATE_OUT_PIN, INPUT);

  loadCardsFromFlash();

  lcdInit();
  lcdShow("SMART PARKING", "6-PRO FEATURES!", true);

  ESP32PWM::allocateTimer(0);
  ESP32PWM::allocateTimer(1);
  moveServoIn(SERVO_IN_CLOSE);
  delay(350); // Khởi động lệch pha 2 Servo để tránh sụt áp lúc bật nguồn
  moveServoOut(SERVO_OUT_CLOSE);

  Wire.begin(RFID_SDA_PIN, RFID_SCL_PIN);
  mfrc522.PCD_Init();
  mfrc522.PCD_WriteRegister(0x0C, 0x10); // Mở khóa Reader Mode cho PN512 (0x82)
  mfrc522.PCD_WriteRegister(0x26, 0x68);

  if (String(WIFI_SSID) != "YOUR_WIFI_SSID") {
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    unsigned long t0 = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - t0 < 7000)
      delay(300);
  }

  beep(2, 70);
  refreshDefaultLcd();
  sendCardsListOverSerial();
}

void loop() {
  // 1. Tự động ngắt xung PWM khi Servo đã xoay xong -> 0mA lúc đứng yên, chống đơ & hết sột soạt!
  if (servoInDetachMs > 0 && millis() > servoInDetachMs) {
    servoIn.detach();
    servoInDetachMs = 0;
  }
  if (servoOutDetachMs > 0 && millis() > servoOutDetachMs) {
    servoOut.detach();
    servoOutDetachMs = 0;
  }

  // 2. Nhận lệnh điều khiển thời gian thực từ Web Dashboard qua cổng Serial
  while (Serial.available()) {
    String line = Serial.readStringUntil('\n');
    executeCommand(line);
  }

  // 2. Đọc 4 cảm biến hồng ngoại LM393
  s1Full = (digitalRead(IR_SLOT1_PIN) == LOW);
  s2Full = (digitalRead(IR_SLOT2_PIN) == LOW);
  carAtInGate = (digitalRead(IR_GATE_IN_PIN) == LOW);
  carAtOutGate = (digitalRead(IR_GATE_OUT_PIN) == LOW);

  // Hết hạn đặt chỗ tự động sau 3 phút
  if (slot1ReservedPlate.length() > 0 && millis() > slot1ResExpireMs)
    slot1ReservedPlate = "";
  if (slot2ReservedPlate.length() > 0 && millis() > slot2ResExpireMs)
    slot2ReservedPlate = "";

  // 3. Kiểm tra Xe đỗ lụi không quẹt thẻ (Tailgating / Ghost Car Detection)
  int physicalCars = (s1Full ? 1 : 0) + (s2Full ? 1 : 0);
  if (physicalCars > authorizedCarsInside && !emergencyMode) {
    if (tailgateStartMs == 0)
      tailgateStartMs = millis();
    else if (millis() - tailgateStartMs > 4000 && !tailgateAlarmActive) {
      tailgateAlarmActive = true;
      beep(3, 120);
      Serial.println("@EVENT:{\"type\":\"ALARM_TAILGATE\",\"msg\":\"Phat hien "
                     "xe do vao o nhung chua quet the Check-in!\"}");
    }
  } else {
    tailgateStartMs = 0;
    tailgateAlarmActive = false;
  }

  // 4. Kiểm tra Xe chết máy / dừng chắn ngang cổng quá 8 giây (Gate Jam Alert)
  if (carAtInGate) {
    if (gateInBlockStartMs == 0)
      gateInBlockStartMs = millis();
  } else
    gateInBlockStartMs = 0;

  if (carAtOutGate) {
    if (gateOutBlockStartMs == 0)
      gateOutBlockStartMs = millis();
  } else
    gateOutBlockStartMs = 0;

  bool nowJammed =
      ((gateInBlockStartMs > 0 && millis() - gateInBlockStartMs > 8000) ||
       (gateOutBlockStartMs > 0 && millis() - gateOutBlockStartMs > 8000));
  if (nowJammed && !gateJamAlarmActive && !emergencyMode) {
    gateJamAlarmActive = true;
    beep(2, 150);
    Serial.println("@EVENT:{\"type\":\"ALARM_JAM\",\"msg\":\"Canh bao xe dung "
                   "chan ngang mat cam bien cong qua 8 giay!\"}");
  } else if (!nowJammed) {
    gateJamAlarmActive = false;
  }

  // 5. Chế độ PCCC Khẩn cấp: nháy còi cảnh báo định kỳ
  if (emergencyMode) {
    if (millis() - emergencyBlinkMs > 1200) {
      emergencyBlinkMs = millis();
      emergencyBlinkState = !emergencyBlinkState;
      if (emergencyBlinkState)
        beep(1, 120);
    }
  } else {
    // Đóng cổng tự động & chống sập vào xe (Anti-Crush)
    if (gateInOpen) {
      if (carAtInGate)
        gateInTimer = millis();
      else if (millis() - gateInTimer > 3500) {
        moveServoIn(SERVO_IN_CLOSE);
        gateInOpen = false;
      }
    }
    if (gateOutOpen) {
      if (carAtOutGate)
        gateOutTimer = millis();
      else if (millis() - gateOutTimer > 3500) {
        moveServoOut(SERVO_OUT_CLOSE);
        gateOutOpen = false;
      }
    }
  }

  // Hết thời gian chờ Camera / Thanh toán QR (sau 25 giây tự hủy phiên chờ)
  if ((waitingCameraVerify || waitingQrPayment) &&
      (millis() - pendingActionStartMs > 25000)) {
    waitingCameraVerify = false;
    waitingQrPayment = false;
    beep(2, 100);
  }

  // Cập nhật màn hình LCD khi không bận hiện thông báo mở cổng
  if (!gateInOpen && !gateOutOpen) {
    refreshDefaultLcd();
  }

  // 6. Đọc thẻ từ RFID/NFC PN512 (0x28)
  mfrc522.PCD_WriteRegister(0x0C, 0x10);
  if (!waitingCameraVerify && !waitingQrPayment &&
      mfrc522.PICC_IsNewCardPresent() && mfrc522.PICC_ReadCardSerial()) {
    String uidStr = "";
    for (byte i = 0; i < mfrc522.uid.size; i++) {
      if (mfrc522.uid.uidByte[i] < 0x10)
        uidStr += "0";
      uidStr += String(mfrc522.uid.uidByte[i], HEX);
      if (i < mfrc522.uid.size - 1)
        uidStr += " ";
    }
    uidStr.toUpperCase();
    mfrc522.PICC_HaltA();

    processCardSwipe(uidStr);
    delay(450);
  }

  // 7. Phát dữ liệu Telemetry định kỳ lên Web Dashboard & Cloud
  if (millis() - lastTelemetryMs > 450) {
    lastTelemetryMs = millis();
    sendSerialTelemetry();
  }
  if (millis() - lastFirebaseSyncMs > 2500) {
    lastFirebaseSyncMs = millis();
    syncToFirebaseCloud();
  }

  delay(30);
}
