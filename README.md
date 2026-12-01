# NOVA LC79 Mathematical Engine — bản tất cả file cùng thư mục

## Cài đặt
Yêu cầu Node.js 18+.
```bash
npm install
npm start
```
Mở http://localhost:3000

## Cấu trúc
Tất cả file chạy nằm cùng một thư mục:
- server.js
- index.html
- package.json
- predictions.json (tự tạo khi server chạy)
- README.md

## API nguồn
Mặc định: https://wtxmd52.tele68.com/v1/txmd5/sessions
Có thể đổi bằng biến môi trường `LC79_MD5_API`.

## Endpoint
- GET /api/health
- GET /api/history
- GET /api/analyze
- GET /api/backtest?limit=100
- GET /api/predictions
- POST /api/predictions
- POST /api/predictions/evaluate với JSON `{"id":123,"actual":"T"}`

Quy tắc: Tài 11–17, Xỉu 4–10, bộ ba bị loại. Backtest dùng tối đa 100 phiên gần nhất, yêu cầu tối thiểu 20 phiên lịch sử trước mỗi dự báo. Ensemble chia đều 1/8, chưa được tối ưu hoặc chứng minh lợi thế.
