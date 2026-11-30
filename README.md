# NOVA VN PRO · LC79

- Màn hình chọn LC79 theo mẫu thẻ người dùng cung cấp.
- LC79 có hai bàn: Hũ (chờ API) và MD5 (đang kết nối API).
- Backend tự đồng bộ và xử lý dự đoán mỗi 8 giây, kể cả khi không mở giao diện.
- Lịch sử chỉ hiện phiên đã có dự đoán.
- Trang lịch sử tối giản: nút quay lại, bảng lịch sử và dòng bản quyền tiếng Việt.
- Chế độ đảo: bật sau 2 lần thua liên tiếp ở chế độ thường; tắt sau 2 lần thua liên tiếp trong chế độ đảo.

## Chạy
Node.js 18+:
```bash
npm install
npm start
```
Mở `http://localhost:3000`.

Render:
- Build: `npm install`
- Start: `npm start`

API MD5: `https://wtxmd52.tele68.com/v1/txmd5/sessions`
