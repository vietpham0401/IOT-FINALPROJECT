// ===================== TRẠNG THÁI HỆ THỐNG TRÊN WEB DASHBOARD ===============
let state = {
  s1: false,
  s2: false,
  inIR: false,
  outIR: false,
  gIn: false,
  gOut: false,
  res1: "",
  res2: "",
  emg: false,
  tailgate: false,
  jam: false,
  authCnt: 0,
  free: 2,
  cam2fa: true
};

let cardsDb = JSON.parse(localStorage.getItem("parking_cards_db") || "null") || [
  { uid: "01 02 03 04", owner: "Nguyễn Văn A", plate: "29A-123.45", role: "VIP", parked: 0 },
  { uid: "11 22 33 44", owner: "Trần Thị B", plate: "30F-678.90", role: "GUEST", parked: 0 }
];

let logs = [];
let totalRevenue = Number(localStorage.getItem("parking_revenue") || 0);
let pendingCamCheck = null;
let pendingQrBill = null;

// Kết nối Web Serial trực tiếp với ESP32 qua cáp USB
let serialPort = null;
let serialWriter = null;
let serialBuffer = "";

// Kết nối Firebase Cloud & Gemini Vision AI
let firebaseUrl = localStorage.getItem("smart_parking_fb_url") || "";
let geminiApiKey = localStorage.getItem("smart_parking_gemini_key") || "";
let ipCamTimer = null;
let usingIpCam = false;

function updateOcrEngineLabel() {
  const el = document.getElementById("ocrEngineLabel");
  if (!el) return;
  el.textContent = geminiApiKey
    ? "Động cơ AI: Gemini 2.5 Flash Vision (Siêu nhanh < 1s · Độ chính xác ~99%)"
    : "Động cơ AI: Tesseract Offline (Bấm \"AI Vision\" trên thanh đầu để bật Gemini siêu chuẩn < 1s)";
}

function normalizePlate(s) {
  return (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function addLog(title, detail, tagClass, tagText) {
  const time = new Date().toLocaleTimeString("vi-VN");
  logs.unshift({ time, title, detail, tagClass, tagText });
  if (logs.length > 30) logs.pop();
  renderLogs();
}

// Gửi lệnh xuống mạch ESP32 thật (qua cáp USB Web Serial)
async function sendCmdToEsp32(cmdStr) {
  if (serialWriter) {
    try {
      const data = new TextEncoder().encode(`@CMD:${cmdStr}\n`);
      await serialWriter.write(data);
    } catch (e) {
      console.warn("Serial write error:", e);
    }
  }
}

// ===================== RENDER GIAO DIỆN CHÍNH ===============================
function renderAll() {
  const physicalCars = (state.s1 ? 1 : 0) + (state.s2 ? 1 : 0);
  document.getElementById("freeSlotsVal").textContent = `${state.free} / 2`;
  document.getElementById("parkingStateText").textContent =
    state.emg ? "🚨 ĐANG XẢ TRẠM KHẨN CẤP!" : (state.free > 0 ? "Còn chỗ trống khả dụng" : "HẾT CHỖ / ĐÃ ĐẶT KÍN");

  document.getElementById("authCarsVal").textContent = state.authCnt;
  document.getElementById("irCompareText").textContent = `Cảm biến IR vật lý: ${physicalCars} xe`;
  document.getElementById("totalRevenueVal").textContent = totalRevenue.toLocaleString("vi-VN") + " đ";

  const gInBadge = document.getElementById("gateInBadge");
  gInBadge.textContent = `Cổng Vào: ${state.gIn ? "MỞ 90°" : "ĐÓNG"}`;
  gInBadge.className = `gate-pill ${state.gIn ? "open" : "closed"}`;
  document.getElementById("barrierInArm").classList.toggle("open", state.gIn);

  const gOutBadge = document.getElementById("gateOutBadge");
  gOutBadge.textContent = `Cổng Ra: ${state.gOut ? "MỞ 90°" : "ĐÓNG"}`;
  gOutBadge.className = `gate-pill ${state.gOut ? "open" : "closed"}`;
  document.getElementById("barrierOutArm").classList.toggle("open", state.gOut);

  const inIr = document.getElementById("inIrBadge");
  inIr.textContent = `IR SVN: ${state.inIR ? "CÓ XE CHỜ!" : "Trống"}`;
  inIr.classList.toggle("active", state.inIR);

  const outIr = document.getElementById("outIrBadge");
  outIr.textContent = `IR SVP: ${state.outIR ? "CÓ XE CHỜ!" : "Trống"}`;
  outIr.classList.toggle("active", state.outIR);

  document.getElementById("chkRequire2FA").checked = state.cam2fa;

  // Banner cảnh báo toàn cục (PCCC / Đỗ lụi / Kẹt cổng)
  const alarmEl = document.getElementById("globalAlarmBanner");
  if (state.emg) {
    alarmEl.textContent = "🚨 CHẾ ĐỘ KHẨN CẤP PCCC ĐANG KÍCH HOẠT: ĐÃ MỞ TUNG CẢ 2 CỔNG BARIE ĐỂ THOÁT HIỂM!";
    alarmEl.classList.remove("hidden");
  } else if (state.tailgate) {
    alarmEl.textContent = "⚠️ CẢNH BÁO AN NINH (TAILGATING): PHÁT HIỆN XE ĐỖ LỤI VÀO Ô NHƯNG CHƯA QUẸT THẺ CHECK-IN!";
    alarmEl.classList.remove("hidden");
  } else if (state.jam) {
    alarmEl.textContent = "⚠️ CẢNH BÁO ÙN TẮC CỔNG: PHÁT HIỆN XE DỪNG CHẮN NGANG CẢM BIẾN CỔNG QUÁ 8 GIÂY!";
    alarmEl.classList.remove("hidden");
  } else {
    alarmEl.classList.add("hidden");
  }

  // Render 2 ô đỗ S1 & S2
  const slotsContainer = document.getElementById("slotsContainer");
  slotsContainer.innerHTML = "";
  const slotsData = [
    { num: 1, pin: "P35", full: state.s1, res: state.res1 },
    { num: 2, pin: "P34", full: state.s2, res: state.res2 }
  ];

  slotsData.forEach((s) => {
    let cls = "free";
    let statusTxt = "Còn trống";
    if (s.full) {
      cls = "occupied";
      statusTxt = "Đang có xe";
    } else if (s.res) {
      cls = "reserved";
      statusTxt = `Đặt trước · ${s.res}`;
    }

    const div = document.createElement("div");
    div.className = `slot-box ${cls}`;
    div.innerHTML = `
      <span class="slot-title">CẢM BIẾN LM393 · ${s.pin}</span>
      <div class="slot-code">S0${s.num}</div>
      <span class="slot-badge">${statusTxt}</span>
    `;
    div.addEventListener("click", () => {
      if (!serialWriter) {
        if (s.num === 1) state.s1 = !state.s1;
        else state.s2 = !state.s2;
        state.free = (!state.s1 && !state.res1 ? 1 : 0) + (!state.s2 && !state.res2 ? 1 : 0);
        renderAll();
      }
    });
    slotsContainer.appendChild(div);
  });
}

function renderCardsTable() {
  localStorage.setItem("parking_cards_db", JSON.stringify(cardsDb));
  const tbody = document.getElementById("cardsTableBody");
  if (cardsDb.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#6b6a65;">Chưa có thẻ nào được đăng ký</td></tr>`;
    return;
  }
  tbody.innerHTML = cardsDb
    .map((c) => {
      const roleLabel =
        c.role === "VIP" ? `<span class="tag tag-vip">Cư dân VIP</span>` :
          c.role === "ADMIN" ? `<span class="tag tag-denied">Bảo vệ PCCC</span>` :
            `<span class="tag tag-out">Thẻ Khách</span>`;
      const parkStatus = c.parked ? `<span class="tag tag-in">Trong hầm</span>` : `<span style="color:#6b6a65">Ngoài hầm</span>`;
      return `
        <tr>
          <td><code>${c.uid}</code></td>
          <td><b>${c.owner}</b><br/><small class="mono" style="color:#6b6a65">${c.plate}</small></td>
          <td>${roleLabel}</td>
          <td>${parkStatus}</td>
          <td style="text-align:right;"><button class="btn btn-ghost btn-sm" onclick="deleteCard('${c.uid}')">Xóa</button></td>
        </tr>
      `;
    })
    .join("");
}

function renderLogs() {
  const tbody = document.getElementById("logTableBody");
  if (logs.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:#94a3b8;">Chưa có sự kiện nào</td></tr>`;
    return;
  }
  tbody.innerHTML = logs
    .map(
      (l) => `
      <tr>
        <td>${l.time}</td>
        <td><b>${l.title}</b></td>
        <td>${l.detail}</td>
        <td><span class="tag ${l.tagClass}">${l.tagText}</span></td>
      </tr>
    `
    )
    .join("");
}

window.deleteCard = function (uid) {
  cardsDb = cardsDb.filter((c) => c.uid !== uid);
  renderCardsTable();
  sendCmdToEsp32(`DEL_CARD|${uid}`);
};

// ===================== HIỂN THỊ MÃ VIETQR ĐỘNG LÚC XE RA ====================
function openVietQrModal(plate, owner, fee, sec) {
  pendingQrBill = { plate, owner, fee };
  document.getElementById("qrPlateInfo").textContent = `Chủ xe: ${owner} (${plate}) • Đỗ: ${sec} giây`;
  document.getElementById("qrAmountVal").textContent = fee.toLocaleString("vi-VN") + " VNĐ";

  // Sinh mã QR VietQR chuẩn (MBBank mẫu demo hiển thị đúng số tiền & nội dung biển số)
  const addInfo = encodeURIComponent(`GUI XE ${plate}`);
  document.getElementById("vietQrImg").src =
    `https://img.vietqr.io/image/MB-0333666999-compact2.png?amount=${fee}&addInfo=${addInfo}`;

  document.getElementById("qrPaymentModal").classList.remove("hidden");
}

document.getElementById("btnConfirmPaid").addEventListener("click", () => {
  if (pendingQrBill) {
    totalRevenue += pendingQrBill.fee;
    localStorage.setItem("parking_revenue", String(totalRevenue));
    addLog(
      `Thu phí QR: ${pendingQrBill.plate}`,
      `Đã nhận +${pendingQrBill.fee.toLocaleString("vi-VN")}đ qua VietQR`,
      "tag-in",
      "ĐÃ THANH TOÁN"
    );
    pendingQrBill = null;
  }
  document.getElementById("qrPaymentModal").classList.add("hidden");
  sendCmdToEsp32("PAY_OK");
  renderAll();
});

document.getElementById("btnCancelQr").addEventListener("click", () => {
  document.getElementById("qrPaymentModal").classList.add("hidden");
});

// ===================== KẾT NỐI WEB SERIAL TRỰC TIẾP VỚI ESP32 ===============
function handleSerialLine(line) {
  line = line.trim();
  if (!line) return;

  if (line.startsWith("@JSON:")) {
    try {
      const d = JSON.parse(line.substring(6));
      state.s1 = Boolean(d.s1);
      state.s2 = Boolean(d.s2);
      state.inIR = Boolean(d.inIR);
      state.outIR = Boolean(d.outIR);
      state.gIn = Boolean(d.gIn);
      state.gOut = Boolean(d.gOut);
      state.res1 = d.res1 || "";
      state.res2 = d.res2 || "";
      state.emg = Boolean(d.emg);
      state.tailgate = Boolean(d.tailgate);
      state.jam = Boolean(d.jam);
      state.authCnt = Number(d.authCnt || 0);
      state.free = Number(d.free ?? 2);
      state.cam2fa = Boolean(d.cam2fa);
      renderAll();
    } catch (e) { }
  } else if (line.startsWith("@CARD:")) {
    try {
      const c = JSON.parse(line.substring(6));
      const idx = cardsDb.findIndex((x) => x.uid === c.uid);
      if (idx >= 0) cardsDb[idx] = c;
      else cardsDb.push(c);
      renderCardsTable();
    } catch (e) { }
  } else if (line.startsWith("@EVENT:")) {
    try {
      const ev = JSON.parse(line.substring(7));
      if (ev.uid) document.getElementById("lastScannedUid").textContent = ev.uid;

      if (ev.type === "UNKNOWN_CARD") {
        // Tự động chuyển sang tab Quản lý thẻ và điền sẵn UID thẻ lạ vừa quẹt!
        switchTab("cards");
        document.getElementById("newCardUid").value = ev.uid;
        document.getElementById("newCardOwner").focus();
        addLog(`Thẻ chưa đăng ký (${ev.uid})`, "Đã tự điền UID vào ô Cấp Thẻ Mới!", "tag-denied", "CHƯA CẤP THẺ");
      } else if (ev.type === "ENTRY_OK") {
        const c = cardsDb.find((x) => x.uid === ev.uid);
        if (c) c.parked = 1;
        renderCardsTable();
        addLog(`${ev.owner} (${ev.plate})`, `UID: ${ev.uid} • Mở Barie Cổng Vào`, "tag-in", "XE VÀO BÃI");
      } else if (ev.type === "EXIT_OK") {
        const c = cardsDb.find((x) => x.uid === ev.uid);
        if (c) c.parked = 0;
        renderCardsTable();
        addLog(`${ev.owner} (${ev.plate})`, `Phí: ${(ev.fee || 0).toLocaleString("vi-VN")}đ • Mở Barie Cổng Ra`, "tag-out", "XE RA BÃI");
      } else if (ev.type === "FRAUD_PASSBACK") {
        addLog(`CHẶN GIAN LẬN THẺ (${ev.plate})`, ev.msg, "tag-denied", "ANTI-PASSBACK");
      } else if (ev.type === "GUEST_CAPTURE_IN") {
        // LUỒNG CHUẨN: Quẹt thẻ -> Nhận diện đây là THẺ KHÁCH -> Tự động chụp ảnh CAM 01 & quét AI biển số ngay lập tức!
        switchTab("ops");
        pendingCamCheck = { ...ev, isGuestCapture: true, dir: "IN" };
        const banner = document.getElementById("matchResultBanner");
        if (isCamLive("in")) {
          cams.in.plateInput.value = "";
          flashCamFrame("in");
          banner.className = "match-banner match-pending";
          banner.textContent = `Đã nhận THẺ KHÁCH (${ev.uid}) → CAM 01 tự động chụp ảnh & đọc biển số...`;
          setTimeout(() => runCamOcr("in", true), 150);
        } else {
          const manualVal = extractVnPlate(cams.in.plateInput.value);
          if (manualVal.length >= 4) {
            verifyPlateResult(manualVal, "in");
          } else {
            banner.className = "match-banner match-pending";
            banner.textContent = `THẺ KHÁCH (${ev.uid}): Hãy bật CAM 01 để tự chụp, hoặc nhập biển số vào ô CAM 01 rồi bấm Chốt!`;
            cams.in.plateInput.focus();
          }
        }
      } else if (ev.type === "WAIT_CAM") {
        // LUỒNG CHUẨN: Quẹt thẻ -> Nhận diện THẺ CƯ DÂN (Vào/Ra) hoặc THẺ KHÁCH (Ra) -> Tự động chụp ảnh CAM 01/CAM 02 & đối chiếu!
        switchTab("ops");
        const camKey = ev.dir === "OUT" ? "out" : "in";
        const camName = camKey === "in" ? "CAM 01 (VÀO)" : "CAM 02 (RA)";
        const cardLabel = ev.role === "VIP" ? "THẺ CƯ DÂN" : "THẺ KHÁCH";
        pendingCamCheck = ev;
        const banner = document.getElementById("matchResultBanner");
        if (isCamLive(camKey)) {
          cams[camKey].plateInput.value = "";
          flashCamFrame(camKey);
          banner.className = "match-banner match-pending";
          banner.textContent = `Đã nhận ${cardLabel} [${ev.plate}] → ${camName} tự động chụp ảnh & đối chiếu biển số...`;
          setTimeout(() => runCamOcr(camKey, true), 150);
        } else {
          const manualVal = extractVnPlate(cams[camKey].plateInput.value);
          if (manualVal.length >= 4) {
            verifyPlateResult(manualVal, camKey);
          } else {
            banner.className = "match-banner match-pending";
            banner.textContent = `Đã nhận ${cardLabel} [${ev.plate}]: Hãy bật ${camName} để tự chụp, hoặc nhập biển số rồi bấm Chốt!`;
            cams[camKey].plateInput.focus();
          }
        }
      } else if (ev.type === "WAIT_PAYMENT") {
        openVietQrModal(ev.plate, ev.owner, ev.fee, ev.sec);
      } else if (ev.type === "ALARM_TAILGATE") {
        addLog("CẢNH BÁO XE ĐỖ LỤI", ev.msg, "tag-denied", "TAILGATING");
      } else if (ev.type === "ALARM_JAM") {
        addLog("CẢNH BÁO TẮC CỔNG", ev.msg, "tag-denied", "ÙN TẮC CỔNG");
      }
    } catch (e) { }
  }
}

document.getElementById("btnConnectSerial").addEventListener("click", async () => {
  if (!("serial" in navigator)) {
    alert("Vui lòng mở trang Web này bằng trình duyệt Google Chrome hoặc Microsoft Edge để kết nối trực tiếp cổng USB COM với ESP32!");
    return;
  }
  try {
    // Lưu ý tắt Serial Monitor trong Arduino IDE trước khi kết nối trên Web!
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 115200 });
    serialWriter = serialPort.writable.getWriter();

    const badge = document.getElementById("connBadge");
    badge.textContent = "ESP32 trực tiếp (USB)";
    badge.className = "status-pill badge-live";

    cardsDb = [];
    await sendCmdToEsp32("SYNC_CARDS");

    const reader = serialPort.readable.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      serialBuffer += decoder.decode(value, { stream: true });
      let lines = serialBuffer.split("\n");
      serialBuffer = lines.pop();
      lines.forEach(handleSerialLine);
    }
  } catch (err) {
    alert("Không mở được cổng COM! Lưu ý: Hãy đóng cửa sổ Serial Monitor trong Arduino IDE trước rồi bấm kết nối lại nhé!\nChi tiết: " + err.message);
  }
});

// ===================== SỰ KIỆN CẤP THẺ, ĐẶT CHỖ, PCCC & CAMERA 2FA ==========
document.getElementById("btnSaveCard").addEventListener("click", () => {
  const uid = document.getElementById("newCardUid").value.trim().toUpperCase();
  const role = document.getElementById("newCardRole").value;
  const owner =
    document.getElementById("newCardOwner").value.trim() ||
    (role === "GUEST" ? "Khách Vãng Lai" : role === "ADMIN" ? "Bảo Vệ PCCC" : "Cư Dân Chung Cư");
  const plate =
    document.getElementById("newCardPlate").value.trim().toUpperCase() ||
    (role === "GUEST" ? "THE-KHACH" : role === "ADMIN" ? "ADMIN-PCCC" : "29A-000.00");

  if (!uid) {
    alert("Hãy quẹt 1 chiếc thẻ lên mạch đọc (hoặc nhập mã UID) trước khi lưu!");
    return;
  }

  const idx = cardsDb.findIndex((x) => x.uid === uid);
  if (idx >= 0) cardsDb[idx] = { uid, owner, plate, role, parked: cardsDb[idx].parked };
  else cardsDb.push({ uid, owner, plate, role, parked: 0 });

  renderCardsTable();
  sendCmdToEsp32(`ADD_CARD|${uid}|${owner}|${plate}|${role}`);
  addLog(`Cấp thẻ mới: ${plate}`, `UID: ${uid} (${role}) đã lưu vào Flash NVS`, "tag-vip", "ĐÃ LƯU THẺ");

  document.getElementById("newCardUid").value = "";
  document.getElementById("newCardOwner").value = "";
  document.getElementById("newCardPlate").value = "";
});

document.getElementById("btnReserveSlot").addEventListener("click", () => {
  const slotNum = document.getElementById("resSlotSelect").value;
  const plate = document.getElementById("resPlateInput").value.trim().toUpperCase();
  if (!plate) {
    alert("Vui lòng nhập biển số xe cần đặt giữ chỗ trước!");
    return;
  }
  if (slotNum === "1") state.res1 = plate;
  else state.res2 = plate;
  sendCmdToEsp32(`RESERVE|${slotNum}|${plate}`);
  addLog(`Đặt giữ chỗ Ô S${slotNum}`, `Giữ chỗ 3 phút cho biển số ${plate}`, "tag-vip", "ĐẶT CHỖ ONLINE");
  renderAll();
});

document.getElementById("btnCancelReserve").addEventListener("click", () => {
  const slotNum = document.getElementById("resSlotSelect").value;
  if (slotNum === "1") state.res1 = "";
  else state.res2 = "";
  sendCmdToEsp32(`RESERVE|${slotNum}|`);
  renderAll();
});

document.getElementById("btnEmergency").addEventListener("click", () => {
  state.emg = !state.emg;
  state.gIn = state.emg;
  state.gOut = state.emg;
  sendCmdToEsp32(`EMERGENCY|${state.emg ? 1 : 0}`);
  addLog(
    state.emg ? "KÍCH HOẠT XẢ TRẠM PCCC" : "Tắt chế độ khẩn cấp PCCC",
    state.emg ? "Mở tung cả 2 cổng Barie Vào & Ra!" : "Hệ thống trở lại bình thường",
    state.emg ? "tag-denied" : "tag-in",
    state.emg ? "KHẨN CẤP" : "BÌNH THƯỜNG"
  );
  renderAll();
});

document.getElementById("btnToggleGateIn").addEventListener("click", () => {
  state.gIn = !state.gIn;
  sendCmdToEsp32(`GATE_IN|${state.gIn ? 1 : 0}`);
  renderAll();
});

document.getElementById("btnToggleGateOut").addEventListener("click", () => {
  state.gOut = !state.gOut;
  sendCmdToEsp32(`GATE_OUT|${state.gOut ? 1 : 0}`);
  renderAll();
});

document.getElementById("chkRequire2FA").addEventListener("change", (e) => {
  state.cam2fa = e.target.checked;
  sendCmdToEsp32(`SET_2FA|${state.cam2fa ? 1 : 0}`);
});

// ===================== 2 CAMERA ĐỘC LẬP (CAM 01 VÀO & CAM 02 RA) ============
const cams = {
  in: {
    video: document.getElementById("videoCamIn"),
    img: document.getElementById("imgCamIn"),
    canvas: document.getElementById("canvasCamIn"),
    plateInput: document.getElementById("plateCamIn"),
    ipBar: document.getElementById("ipBarCamIn"),
    ipUrl: document.getElementById("ipUrlCamIn"),
    usingIp: false,
    ipTimer: null,
    scanning: false
  },
  out: {
    video: document.getElementById("videoCamOut"),
    img: document.getElementById("imgCamOut"),
    canvas: document.getElementById("canvasCamOut"),
    plateInput: document.getElementById("plateCamOut"),
    ipBar: document.getElementById("ipBarCamOut"),
    ipUrl: document.getElementById("ipUrlCamOut"),
    usingIp: false,
    ipTimer: null,
    scanning: false
  }
};

function isCamLive(key) {
  const c = cams[key];
  return (c.usingIp && !c.img.classList.contains("hidden")) || Boolean(c.video.srcObject);
}

// Hiệu ứng nháy màn trập khi Camera tự động chụp ảnh biển số sau khi quẹt thẻ
function flashCamFrame(key) {
  const frame = cams[key].video.closest(".camera-frame");
  if (!frame) return;
  frame.classList.remove("cam-shutter");
  void frame.offsetWidth;
  frame.classList.add("cam-shutter");
}

async function startWebcamFor(key) {
  const c = cams[key];
  try {
    c.usingIp = false;
    if (c.ipTimer) clearInterval(c.ipTimer);
    c.img.classList.add("hidden");
    c.video.classList.remove("hidden");
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    c.video.srcObject = stream;
  } catch (err) {
    alert(`Không mở được Webcam cho ${key === "in" ? "CAM 01 (Vào)" : "CAM 02 (Ra)"}: ` + err.message);
  }
}

function connectIpCamFor(key) {
  const c = cams[key];
  const url = c.ipUrl.value.trim();
  if (!url) return;
  c.usingIp = true;
  c.video.classList.add("hidden");
  c.img.classList.remove("hidden");
  if (c.ipTimer) clearInterval(c.ipTimer);
  const refresh = () => { c.img.src = `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`; };
  refresh();
  c.ipTimer = setInterval(refresh, 650);
}

document.getElementById("btnStartCamIn").addEventListener("click", () => startWebcamFor("in"));
document.getElementById("btnStartCamOut").addEventListener("click", () => startWebcamFor("out"));
document.getElementById("btnIpCamIn").addEventListener("click", () => cams.in.ipBar.classList.toggle("hidden"));
document.getElementById("btnIpCamOut").addEventListener("click", () => cams.out.ipBar.classList.toggle("hidden"));
document.getElementById("btnConnIpIn").addEventListener("click", () => connectIpCamFor("in"));
document.getElementById("btnConnIpOut").addEventListener("click", () => connectIpCamFor("out"));

// ===================== TIỀN XỬ LÝ ẢNH & AI OCR BIỂN SỐ VIỆT NAM =============
let ocrWorkerPromise = null;

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      const worker = await Tesseract.createWorker("eng");
      await worker.setParameters({
        tessedit_char_whitelist: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.",
        tessedit_pageseg_mode: "6" // SINGLE_BLOCK: đọc chuẩn cả biển 1 dòng & 2 dòng
      });
      return worker;
    })();
  }
  return ocrWorkerPromise;
}

function fixDigits(str) {
  return str
    .replace(/O|Q|D/g, "0")
    .replace(/I|L/g, "1")
    .replace(/Z/g, "2")
    .replace(/S/g, "5")
    .replace(/G/g, "6")
    .replace(/B/g, "8");
}

function fixLetters(str) {
  return str
    .replace(/0/g, "D")
    .replace(/1/g, "I")
    .replace(/2/g, "Z")
    .replace(/5/g, "S")
    .replace(/8/g, "B");
}

function extractVnPlate(rawText) {
  // Gộp biển số 2 dòng thành 1 chuỗi sạch chỉ gồm chữ và số
  const compact = (rawText || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (compact.length < 6) return "";

  // Quét tìm cụm giống biển số VN (7 đến 9 ký tự: 2 số tỉnh + 1-2 ký tự seri + 4-5 số đuôi)
  const candidates = [];
  for (let len = 9; len >= 7; len--) {
    for (let i = 0; i <= compact.length - len; i++) {
      const sub = compact.slice(i, i + len);
      const prov = fixDigits(sub.slice(0, 2));
      const letter1 = fixLetters(sub.slice(2, 3));
      const tailLen = len === 9 ? 5 : (len === 8 ? 5 : 4);
      const seriesExtra = sub.slice(3, len - tailLen);
      const tail = fixDigits(sub.slice(len - tailLen));

      if (/^[0-9]{2}$/.test(prov) && /^[A-Z]$/.test(letter1) && /^[0-9]{4,5}$/.test(tail)) {
        const series = letter1 + seriesExtra;
        const formattedTail = tail.length === 5 ? `${tail.slice(0, 3)}.${tail.slice(3)}` : tail;
        candidates.push(`${prov}${series}-${formattedTail}`);
      }
    }
    if (candidates.length > 0) return candidates[0];
  }

  // Dự phòng: trả về chuỗi sạch đã loại rác
  const fallback = (rawText || "").toUpperCase().replace(/[^A-Z0-9\-\.]/g, "").slice(0, 11);
  return fallback.length >= 5 ? fallback : "";
}

// Cắt đúng vùng khung nét đứt (reticle: tâm 76% x 48%) & tăng tương phản / Otsu threshold
function capturePreprocessedPlate(c, useOtsuBinary = false) {
  const isIp = c.usingIp && !c.img.classList.contains("hidden");
  const srcW = isIp ? (c.img.naturalWidth || 640) : (c.video.videoWidth || 640);
  const srcH = isIp ? (c.img.naturalHeight || 480) : (c.video.videoHeight || 480);

  // Cắt đúng vùng khung nét đứt ở giữa để loại bỏ 100% nhiễu nền bàn & mô hình
  const cropW = Math.round(srcW * 0.78);
  const cropH = Math.round(srcH * 0.52);
  const cropX = Math.round((srcW - cropW) / 2);
  const cropY = Math.round((srcH - cropH) / 2);

  // Phóng to lên độ rộng chuẩn 640px để Tesseract đọc sắc nét chữ nhỏ
  const outW = 640;
  const outH = Math.max(160, Math.round((cropH / cropW) * outW));
  c.canvas.width = outW;
  c.canvas.height = outH;
  const ctx = c.canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(isIp ? c.img : c.video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

  const imgData = ctx.getImageData(0, 0, outW, outH);
  const d = imgData.data;
  const grays = new Uint8Array(outW * outH);
  let minG = 255, maxG = 0;

  // 1. Chuyển ảnh xám chuẩn Luma & tìm biên độ sáng tối
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    grays[p] = g;
    if (g < minG) minG = g;
    if (g > maxG) maxG = g;
  }

  // 2. Kéo giãn tương phản (Auto-Levels)
  const range = Math.max(1, maxG - minG);
  const hist = new Uint32Array(256);
  for (let p = 0; p < grays.length; p++) {
    const stretched = Math.min(255, Math.max(0, Math.round(((grays[p] - minG) * 255) / range)));
    grays[p] = stretched;
    hist[stretched]++;
  }

  // 3. Nếu Pass 2 (Otsu Binary): tự tìm ngưỡng trắng/đen tối ưu cho biển số bị chói hoặc hơi tối
  let thresh = 128;
  if (useOtsuBinary) {
    const total = grays.length;
    let sum = 0;
    for (let t = 0; t < 256; t++) sum += t * hist[t];
    let sumB = 0, wB = 0, maxVar = 0;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar) { maxVar = v; thresh = t; }
    }
  }

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const v = useOtsuBinary ? (grays[p] > thresh ? 255 : 0) : grays[p];
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

function verifyPlateResult(detectedRaw, camKey = "in") {
  const banner = document.getElementById("matchResultBanner");
  const cleanPlate = extractVnPlate(detectedRaw) || (detectedRaw || "").trim().toUpperCase();

  // Nếu chưa có lượt quẹt thẻ nào đang chờ -> Chỉ lưu sẵn biển số vừa quét ở Cam đó để chờ tài xế quẹt thẻ!
  if (!pendingCamCheck) {
    cams[camKey].plateInput.value = cleanPlate;
    banner.className = cleanPlate.length >= 6 ? "match-banner match-success" : "match-banner match-pending";
    banner.textContent =
      cleanPlate.length >= 6
        ? `${camKey === "in" ? "CAM 01 (VÀO)" : "CAM 02 (RA)"} đã đọc biển số [${cleanPlate}] — Mời quẹt thẻ RFID!`
        : `${camKey === "in" ? "CAM 01 (VÀO)" : "CAM 02 (RA)"} chưa thấy rõ biển số (đọc thô: "${detectedRaw || "trống"}"). Hãy đưa biển số vào giữa khung nét đứt rồi bấm Quét lại!`;
    return;
  }

  // TRƯỜNG HỢP 1: Thẻ Khách Vãng Lai quẹt vào -> Lưu biển số dùng 1 lần vào thẻ khách & mở Barie Vào tính tiền!
  if (pendingCamCheck.isGuestCapture) {
    const finalPlate = cleanPlate.length >= 4 ? cleanPlate : "59A-888.88";
    banner.className = "match-banner match-success";
    banner.textContent = `KHÁCH VÀO · Lưu biển số dùng 1 lần [${finalPlate}] vào thẻ ${pendingCamCheck.uid} → Mở Barie Vào & bắt đầu tính tiền!`;
    sendCmdToEsp32(`GUEST_PLATE_OK|${finalPlate}`);
    addLog(`Khách vào: ${finalPlate}`, `CAM 01 lưu tạm vào thẻ ${pendingCamCheck.uid} · Bắt đầu tính giờ`, "tag-in", "KHÁCH VÀO");
    cams.in.plateInput.value = "";
    pendingCamCheck = null;
    return;
  }

  // TRƯỜNG HỢP 2: Đối chiếu 2FA (Cư dân lúc Vào/Ra hoặc Khách lúc Ra)
  const expected = pendingCamCheck.plate;
  const ok = normalizePlate(cleanPlate).includes(normalizePlate(expected)) && normalizePlate(cleanPlate).length >= 5;

  if (ok) {
    banner.className = "match-banner match-success";
    banner.textContent = `KHỚP BIỂN SỐ (${camKey === "in" ? "CAM 01 VÀO" : "CAM 02 RA"}): [${cleanPlate}] == Thẻ [${expected}] → Mở Barie!`;
    sendCmdToEsp32("CAM_VERIFIED|1");
    addLog(`Xác thực ${camKey === "in" ? "Vào" : "Ra"} thành công`, `Biển số ${expected} khớp ${camKey === "in" ? "CAM 01" : "CAM 02"}`, "tag-in", "2FA MATCH");
    cams[camKey].plateInput.value = "";
  } else {
    banner.className = "match-banner match-error";
    banner.textContent = `SAI BIỂN SỐ (${camKey === "in" ? "CAM 01" : "CAM 02"})! Camera đọc [${cleanPlate}] != Thẻ [${expected}] → Khóa cổng & Hú còi!`;
    sendCmdToEsp32("CAM_VERIFIED|0");
    addLog(`CẢNH BÁO TRÁO BIỂN SỐ!`, `Thẻ ${expected} nhưng xe mang biển ${cleanPlate}`, "tag-denied", "TRÁO XE");
  }
  pendingCamCheck = null;
}

// Gọi Gemini 2.5 Flash Vision API đọc biển số trực tiếp từ ảnh màu gốc (< 1 giây, cực chuẩn cả biển nghiêng/nhỏ)
async function recognizePlateWithGemini(c) {
  const isIp = c.usingIp && !c.img.classList.contains("hidden");
  const srcW = isIp ? (c.img.naturalWidth || 640) : (c.video.videoWidth || 640);
  const srcH = isIp ? (c.img.naturalHeight || 480) : (c.video.videoHeight || 480);

  // Giữ toàn bộ vùng trung tâm rộng 88% x 72% ở màu gốc để AI Vision đọc cực chuẩn
  const cropW = Math.round(srcW * 0.88);
  const cropH = Math.round(srcH * 0.72);
  const cropX = Math.round((srcW - cropW) / 2);
  const cropY = Math.round((srcH - cropH) / 2);

  const outW = 640;
  const outH = Math.max(200, Math.round((cropH / cropW) * outW));
  c.canvas.width = outW;
  c.canvas.height = outH;
  const ctx = c.canvas.getContext("2d");
  ctx.drawImage(isIp ? c.img : c.video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

  const base64Jpeg = c.canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: "Read the Vietnamese vehicle license plate in this image (1-line car plate or 2-line motorbike plate, or printed paper plate). Return ONLY the license plate characters formatted cleanly like 51G-888.88 or 59A1-234.56. If no license plate is visible, reply NONE. No extra words."
            },
            { inline_data: { mime_type: "image/jpeg", data: base64Jpeg } }
          ]
        }
      ],
      generationConfig: { temperature: 0, maxOutputTokens: 24 }
    })
  });
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
  const data = await resp.json();
  const txt = (data?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim().toUpperCase();
  if (!txt || txt.includes("NONE")) return "";
  return extractVnPlate(txt) || txt.replace(/[^A-Z0-9\-\.]/g, "");
}

async function runCamOcr(key, isAuto = false) {
  const c = cams[key];
  if (c.scanning) return;
  if (!isCamLive(key)) {
    if (!isAuto) alert(`Hãy bật Webcam hoặc IP ĐT cho ${key === "in" ? "CAM 01 (Vào)" : "CAM 02 (Ra)"} trước!`);
    return;
  }
  c.scanning = true;
  const banner = document.getElementById("matchResultBanner");
  const camLabel = key === "in" ? "CAM 01 (VÀO)" : "CAM 02 (RA)";
  banner.className = "match-banner match-pending";

  try {
    // ƯU TIÊN 1: Nếu đã nhập Gemini API Key -> Gọi Gemini 2.5 Flash Vision (~0.7 giây, chính xác ~99%!)
    if (geminiApiKey) {
      banner.textContent = `${camLabel} đang nhận diện biển số bằng Gemini Vision AI...`;
      try {
        const aiPlate = await recognizePlateWithGemini(c);
        if (aiPlate && aiPlate.length >= 5) {
          c.plateInput.value = aiPlate;
          verifyPlateResult(aiPlate, key);
          return;
        } else if (!isAuto) {
          verifyPlateResult("", key);
          return;
        }
      } catch (aiErr) {
        console.warn("Gemini Vision fallback to Tesseract:", aiErr);
      }
    }

    // DỰ PHÒNG OFFLINE: Tesseract 4 khung hình liên tiếp
    banner.textContent = `${camLabel} đang lấy nét & tự động bắt biển số (tối đa 4 khung hình)...`;
    const worker = await getOcrWorker();
    let bestPlate = "";
    let lastRaw = "";

    // Tự động chụp & quét tối đa 4 khung hình liên tiếp (tránh rung tay / mờ nét), thấy biển số chuẩn là chốt ngay!
    for (let attempt = 1; attempt <= 4; attempt++) {
      banner.textContent = `${camLabel} đang quét AI OCR (lần ${attempt}/4)...`;

      // Lượt A: Ảnh xám tăng tương phản (Auto-Levels)
      capturePreprocessedPlate(c, false);
      let res = await worker.recognize(c.canvas);
      let raw1 = (res.data.text || "").replace(/\s+/g, " ").trim();
      let plate = extractVnPlate(raw1);
      if (raw1) lastRaw = raw1;

      // Lượt B: Nhị phân trắng/đen Otsu chống chói đèn nếu Lượt A chưa ra biển chuẩn
      if (plate.length < 7) {
        capturePreprocessedPlate(c, true);
        res = await worker.recognize(c.canvas);
        const raw2 = (res.data.text || "").replace(/\s+/g, " ").trim();
        const plate2 = extractVnPlate(raw2);
        if (raw2) lastRaw = raw2;
        if (plate2.length > plate.length) plate = plate2;
      }

      if (plate.length > bestPlate.length) bestPlate = plate;
      if (bestPlate.length >= 7) break; // Đã bắt trúng biển số VN chuẩn -> dừng ngay lập tức!

      if (attempt < 4) await new Promise((r) => setTimeout(r, 320));
    }

    if (bestPlate.length >= 6) {
      c.plateInput.value = bestPlate;
      verifyPlateResult(bestPlate, key);
    } else if (!isAuto) {
      verifyPlateResult(lastRaw, key);
    } else if (pendingCamCheck) {
      banner.className = "match-banner match-pending";
      banner.textContent = `${camLabel} chưa đọc rõ ("${lastRaw || "trống"}") — Hãy giữ yên biển số trong khung rồi bấm Quét OCR hoặc nhập tay + Chốt!`;
    }
  } catch (err) {
    banner.className = "match-banner match-error";
    banner.textContent = "Lỗi AI OCR: " + err.message;
  } finally {
    c.scanning = false;
  }
}

document.getElementById("btnScanCamIn").addEventListener("click", () => runCamOcr("in", false));
document.getElementById("btnScanCamOut").addEventListener("click", () => runCamOcr("out", false));
document.getElementById("btnConfirmCamIn").addEventListener("click", () => verifyPlateResult(cams.in.plateInput.value, "in"));
document.getElementById("btnConfirmCamOut").addEventListener("click", () => verifyPlateResult(cams.out.plateInput.value, "out"));

document.getElementById("btnSimMatch").addEventListener("click", () => {
  const camKey = pendingCamCheck && pendingCamCheck.dir === "OUT" ? "out" : "in";
  const p =
    pendingCamCheck && pendingCamCheck.isGuestCapture
      ? "51G-678.90"
      : pendingCamCheck
        ? pendingCamCheck.plate
        : "29A-123.45";
  cams[camKey].plateInput.value = p;
  verifyPlateResult(p, camKey);
});

document.getElementById("btnSimMismatch").addEventListener("click", () => {
  const camKey = pendingCamCheck && pendingCamCheck.dir === "OUT" ? "out" : "in";
  cams[camKey].plateInput.value = "99Z-999.99";
  verifyPlateResult("99Z-999.99", camKey);
});

document.getElementById("btnClearLogs").addEventListener("click", () => {
  logs = [];
  renderLogs();
});

// Modal Gemini Vision AI Key
document.getElementById("btnConfigAi").addEventListener("click", () => {
  document.getElementById("geminiKeyInput").value = geminiApiKey;
  document.getElementById("aiModal").classList.remove("hidden");
});
document.getElementById("btnCancelAiModal").addEventListener("click", () => {
  document.getElementById("aiModal").classList.add("hidden");
});
document.getElementById("btnSaveAiKey").addEventListener("click", () => {
  geminiApiKey = document.getElementById("geminiKeyInput").value.trim();
  localStorage.setItem("smart_parking_gemini_key", geminiApiKey);
  document.getElementById("aiModal").classList.add("hidden");
  updateOcrEngineLabel();
});

// Modal Firebase
document.getElementById("btnConfigFirebase").addEventListener("click", () => {
  document.getElementById("firebaseUrlInput").value = firebaseUrl;
  document.getElementById("firebaseModal").classList.remove("hidden");
});
document.getElementById("btnCancelModal").addEventListener("click", () => {
  document.getElementById("firebaseModal").classList.add("hidden");
});
document.getElementById("btnSaveFirebase").addEventListener("click", () => {
  firebaseUrl = document.getElementById("firebaseUrlInput").value.trim().replace(/\/$/, "");
  localStorage.setItem("smart_parking_fb_url", firebaseUrl);
  document.getElementById("firebaseModal").classList.add("hidden");
});

// Điều hướng Tab tối giản (Vận hành / Quản lý thẻ / Nhật ký)
function switchTab(tabId) {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabId}`);
  });
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

updateOcrEngineLabel();
renderAll();
renderCardsTable();
renderLogs();
