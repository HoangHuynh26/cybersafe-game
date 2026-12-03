# Client mô phỏng Pygame

Năm kịch bản nằm trong `scenarios.json`. `scenario_core.py` xử lý chuyển nhánh và tính điểm cho cả Pygame lẫn FastAPI. Client dùng Pygame Community Edition và vòng lặp tương thích pygbag.

## Chạy trên Windows

Trong thư mục dự án, dùng Python trong `.venv`.

```powershell
& '.\.venv\Scripts\python.exe' -m pip install -r desktop_client/requirements.txt
& '.\.venv\Scripts\python.exe' desktop_client/main.py
```

Bản chạy trực tiếp dùng bộ kịch bản cục bộ. Trên website, mục **Chiến dịch** xử lý cây rẽ nhánh của các bộ đề đang có và lưu tiến độ vào tài khoản.

## Đóng gói cho web

```powershell
& '.\.venv\Scripts\python.exe' desktop_client/build_web.py
```

Bản dựng được ghi vào `app/static/scenario-wasm`. FastAPI phục vụ thư mục này cùng website. Khi đóng gói lại, triển khai cả thư mục `scenario-wasm` cùng mã backend và `desktop_client`. Trình duyệt cần tải runtime WebAssembly của pygbag ở lần đầu.

Khi được nhúng vào một trang hỗ trợ tích hợp, bản Pygame có thể gửi mã kịch bản và danh sách lựa chọn cho trang đó.

[Tài liệu chính thức của pygbag](https://github.com/pygame-web/pygbag)
