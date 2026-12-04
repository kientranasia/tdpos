# HKD Smart / TDPOS Offline Windows VPP Print Bridge Runbook

Runbook này ghi lại cấu hình offline đã nghiệm thu tại VPP: Windows chạy Docker Desktop, Caddy HTTPS nội bộ, mDNS vpp.local, và Print Bridge gửi raw ESC/POS tới ZYWELL K80 qua mạng LAN.

Tài liệu không chứa token, private key, file .env, SQLite production hay bản sao lưu dữ liệu. Các giá trị dưới đây là thông số triển khai và lệnh kiểm tra; thay đường dẫn nếu máy cài đặt khác.

## 1. Kiến trúc và giá trị đã xác nhận

~~~text
Điện thoại cùng Wi-Fi
  -> https://vpp.local:6688
  -> Caddy trong Docker
       /api/*          -> web/api nội bộ
       /print-bridge/* -> host.docker.internal:17650
  -> Node print-bridge/server.mjs trên Windows
  -> TCP 192.168.2.244:9100
  -> ZYWELL K80
~~~

| Thành phần | Giá trị nghiệm thu |
| --- | --- |
| Máy chủ Windows VPP | LAN IPv4 192.168.2.68 |
| Tên mDNS | vpp.local |
| HTTPS offline | https://vpp.local:6688 |
| HTTP phụ để chẩn đoán | http://vpp.local:6687 |
| Print Bridge | Node print-bridge/server.mjs |
| Bridge listener | 0.0.0.0:17650 |
| Máy in | ZYWELL K80, 192.168.2.244:9100 |
| Kiểu in | raw TCP/ESC/POS, khổ K80 42 ký tự |
| Feed trước khi cắt | ESC d 6, sáu dòng |

Trong repository, các điểm nối tương ứng là:

- docker-compose.offline.yml truyền VITE_PRINT_BRIDGE_URL=/print-bridge vào web và cho gateway truy cập host qua host.docker.internal.
- docker/caddy/Caddyfile dùng handle_path /print-bridge/* và proxy tới host.docker.internal:17650. handle_path bỏ tiền tố /print-bridge trước khi chuyển tiếp, nên bridge nhận /health, /test và /print.
- src/lib/printBridge.ts gọi bridge cùng origin HTTPS và tự rơi về browser print nếu bridge không sẵn sàng.
- print-bridge/server.mjs xác thực các endpoint in bằng X-Print-Bridge-Token, không nhận printer host tùy ý từ trình duyệt.

## 2. Điều kiện trước khi cài

- Windows 10/11 Pro, Docker Desktop và Node.js 22 LTS đã cài trên máy VPP.
- Máy VPP dùng mạng Private, có IP LAN cố định hoặc DHCP reservation. Không đặt IP máy in/Windows trong Guest Wi-Fi hoặc mạng có client isolation.
- Docker Desktop được cấu hình khởi động khi người dùng đăng nhập Windows.
- Có Python 3 với launcher py; mDNS dùng thư viện zeroconf chạy trực tiếp trên Windows host, không chạy trong Docker/WSL2.
- Máy in ZYWELL K80 nhận kết nối raw TCP tại 192.168.2.244:9100.
- Bộ cài mDNS nằm trong archive đã commit `tdpos-windows-mdns.zip`; giải nén ra thư mục tạm trên Windows trước khi chạy các lệnh mDNS.

Không dùng docker compose down -v trong quá trình vận hành. Lệnh đó xóa volume SQLite và volume CA của Caddy.

## 3. Cấu hình offline và HTTPS

Tạo .env từ mẫu, chỉ trên máy VPP:

~~~powershell
Copy-Item .env.offline.example .env
notepad .env
~~~

Đặt các giá trị chính:

~~~dotenv
COMPOSE_PROJECT_NAME=tdpos-offline
WEB_HTTP_PORT=6687
WEB_HTTPS_PORT=6688
OFFLINE_MODE=true
DATABASE_PROVIDER=sqlite
DATABASE_MODE=shared
ENABLE_PLATFORM_ADMIN=false
HKDPLUS_HOSTNAME=vpp.local
HKDPLUS_PUBLIC_URL=https://vpp.local:6688
CORS_ORIGINS=https://vpp.local:6688,http://vpp.local:6687,https://localhost:6688,https://127.0.0.1:6688
VITE_PRINT_BRIDGE_URL=/print-bridge
VITE_PRINT_BRIDGE_TOKEN=<cung-mot-token-voi-bridge.env>
~~~

Các secret JWT_SECRET, HKDPLUS_INSTANCE_SECRET, HKDPLUS_INSTANCE_ID và HKDPLUS_SETUP_TOKEN phải là giá trị riêng của instance. Có thể để hệ thống sinh secret trong volume data ở lần cài đầu theo chính sách của deployment, nhưng phải giữ nguyên .env/giá trị sinh ra trong quá trình sao lưu và khôi phục. Không commit .env.

Kiểm tra Compose và khởi động:

~~~powershell
docker compose --env-file .env -f docker-compose.offline.yml config --quiet
docker compose --env-file .env -f docker-compose.offline.yml up -d --build
docker compose --env-file .env -f docker-compose.offline.yml ps
~~~

HTTPS dùng Local CA của Caddy trong volume caddy_data. Xuất CA từ đúng instance khi cần cài trên thiết bị:

~~~bash
./scripts/export-offline-ca.sh vpp-local-ca.crt
~~~

Chỉ phân phối public root certificate qua kênh tin cậy. Không phân phối hoặc commit root.key, thư mục Caddy /data, .env, token hay SQLite.

## 4. Cấu hình Print Bridge

Tạo print-bridge/bridge.env trên máy VPP; file này đã được ignore và không được commit:

~~~powershell
Copy-Item .\print-bridge\bridge.env.example .\print-bridge\bridge.env
notepad .\print-bridge\bridge.env
~~~

Cấu hình nghiệm thu tương ứng:

~~~dotenv
PRINT_BRIDGE_HOST=0.0.0.0
PRINT_BRIDGE_PORT=17650
PRINT_BRIDGE_TOKEN=<token-ngau-nhien-dai-va-duy-nhat>
PRINT_BRIDGE_ALLOWED_ORIGINS=https://vpp.local:6688
PRINT_BRIDGE_PRINTER_MODE=network
PRINT_BRIDGE_PRINTER_HOST=192.168.2.244
PRINT_BRIDGE_PRINTER_PORT=9100
PRINT_BRIDGE_PRINTER_NAME=
PRINT_BRIDGE_PAPER_WIDTH=42
PRINT_BRIDGE_PRE_CUT_FEED_LINES=6
PRINT_BRIDGE_ENCODING=ascii
~~~

PRINT_BRIDGE_TOKEN trong .env phải khớp chính xác token trong bridge.env, vì web bundle gửi token ở header X-Print-Bridge-Token. Tạo token mới thay vì copy giá trị mẫu:

~~~powershell
(New-Guid).Guid + (New-Guid).Guid
~~~

Node chạy foreground để kiểm tra:

~~~powershell
node --env-file=.\print-bridge\bridge.env .\print-bridge\server.mjs
~~~

Bridge dùng raw TCP nên không mở hộp thoại in. Với mode network, địa chỉ máy in là cấu hình cố định ở server; request chỉ gửi nội dung phiếu, số bản in và mã chứng từ.

### Fix cắt giấy K80

server.mjs phát nội dung, sau đó phát lệnh ESC/POS ESC d 6 (1B 64 06) để feed sáu dòng rồi mới phát GS V 0 (1D 56 00) để cắt. Đây là fix đã kiểm thử cho ZYWELL K80 tại VPP, tránh cắt quá sát nội dung. /health trả lại preCutFeedLines: 6 để dễ xác nhận cấu hình đang chạy.

## 5. Caddy route và kiểm tra Schannel

Gateway offline phải có route sau trong docker/caddy/Caddyfile:

~~~caddyfile
handle_path /print-bridge/* {
  reverse_proxy host.docker.internal:17650
}
~~~

Sau khi thay .env hoặc Caddyfile, recreate gateway nếu cần:

~~~powershell
docker compose --env-file .env -f docker-compose.offline.yml up -d --force-recreate gateway
~~~

Kiểm tra cục bộ bridge trước:

~~~powershell
Invoke-RestMethod http://127.0.0.1:17650/health
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:17650/test -Headers @{ 'X-Print-Bridge-Token' = '<token-trong-bridge.env>' } -ContentType 'application/json' -Body '{}'
~~~

Trong mạng offline, Windows curl.exe dùng Schannel có thể báo lỗi kiểm tra certificate revocation vì Local CA không có dịch vụ CRL/OCSP. Chỉ dùng cờ sau để xác minh đường đi trong môi trường offline:

~~~powershell
curl.exe --ssl-no-revoke https://vpp.local:6688/print-bridge/health
curl.exe --ssl-no-revoke -X POST https://vpp.local:6688/print-bridge/test -H "Content-Type: application/json" -H "X-Print-Bridge-Token: <token-trong-bridge.env>" -d "{}"
~~~

--ssl-no-revoke không phải cấu hình tắt kiểm tra TLS cho ứng dụng; không dùng -k để che lỗi certificate. Cài và trust đúng Local CA trên Windows/iPhone/Android, kiểm tra hostname vpp.local, rồi dùng trình duyệt bình thường.

## 6. mDNS vpp.local trên Windows

mDNS phải chạy trên Windows host để multicast UDP 5353 ra LAN; không đặt responder trong Docker Desktop/WSL2.

~~~powershell
$mdnsPackage = Join-Path $env:TEMP 'tdpos-windows-mdns'
Expand-Archive .\tdpos-windows-mdns.zip -DestinationPath $mdnsPackage -Force
py -m pip install -r "$mdnsPackage\scripts\windows\requirements-mdns.txt"
py "$mdnsPackage\scripts\windows\advertise-mdns.py" --ip 192.168.2.68 --hostname vpp.local --port 6688
~~~

Kiểm tra từ điện thoại cùng Wi-Fi, sau đó dừng lệnh thử bằng Ctrl+C. Cài chạy ẩn cùng phiên đăng nhập:

~~~powershell
powershell -ExecutionPolicy Bypass -File "$mdnsPackage\scripts\windows\install-mdns-task.ps1" -ServerIp 192.168.2.68 -HostName vpp.local -HttpsPort 6688
~~~

Installer sao chép advertiser vào C:\TDPOS-mdns và tạo task TDPOS mDNS VPP với pythonw.exe, trigger At log on, Run only when user is logged on, tự restart khi lỗi. Kiểm tra:

~~~powershell
Get-ScheduledTask -TaskName 'TDPOS mDNS VPP'
Get-Content C:\TDPOS-mdns\advertise-mdns.log -Tail 30
~~~

Task mDNS và task Print Bridge đều bắt đầu sau khi người dùng đăng nhập; khóa màn hình vẫn hoạt động, đăng xuất sẽ dừng. Nếu cần chạy trước login thì phải triển khai Windows Service riêng. Không chạy đồng thời hai advertiser cho vpp.local.

## 7. Print Bridge tự khởi động ẩn

Tại thư mục repository trên máy VPP, tạo print-bridge\start-print-bridge.vbs bằng Notepad. Ví dụ đường dẫn đã dùng trong setup:

~~~vbscript
Set shell = CreateObject("WScript.Shell")

shell.CurrentDirectory = "E:\PHANMEM\tdpos"

shell.Run """"C:\Program Files\nodejs\node.exe"" --env-file=""E:\PHANMEM\tdpos\print-bridge\bridge.env"" ""E:\PHANMEM\tdpos\print-bridge\server.mjs""", 0, True
~~~

Đổi E:\PHANMEM\tdpos và đường dẫn node.exe nếu máy cài ở vị trí khác. Lưu đúng phần mở rộng .vbs, không phải .vbs.txt.

Trong Task Scheduler (taskschd.msc) chọn Create Task:

- General: tên TDPOS Print Bridge; chọn Run only when user is logged on.
- Triggers: At log on cho tài khoản Windows hiện tại; có thể delay 30 giây.
- Actions: C:\Windows\System32\wscript.exe.
- Add arguments: //B //Nologo "E:\PHANMEM\tdpos\print-bridge\start-print-bridge.vbs".
- Start in: E:\PHANMEM\tdpos\print-bridge.
- Settings: If the task is already running -> Do not start a new instance; bỏ giới hạn Stop the task if it runs longer than 3 days; bật restart mỗi 1 phút nếu có.

Trước khi bấm Run, dừng cửa sổ Node foreground đang mở bằng Ctrl+C; nếu không sẽ có hai process tranh cổng 17650. Sau đó chạy task, kiểm tra Running và gọi lại hai endpoint health ở mục 5.

## 8. Firewall và bảo vệ mạng LAN

Chỉ mở cho profile Private và LocalSubnet; không port-forward ra Internet:

~~~powershell
New-NetFirewallRule -DisplayName 'TDPOS HTTPS LAN' -Direction Inbound -Protocol TCP -LocalPort 6688 -RemoteAddress LocalSubnet -Profile Private -Action Allow
New-NetFirewallRule -DisplayName 'TDPOS mDNS LAN' -Direction Inbound -Protocol UDP -LocalPort 5353 -RemoteAddress LocalSubnet -Profile Private -Action Allow
New-NetFirewallRule -DisplayName 'TDPOS Print Bridge LAN' -Direction Inbound -Protocol TCP -LocalPort 17650 -RemoteAddress LocalSubnet -Profile Private -Action Allow
~~~

Nếu Caddy trong Docker không truy cập được host bridge sau khi bật firewall, kiểm tra Windows Defender Firewall log và thêm rule hẹp cho Docker Desktop host-gateway theo chính sách máy; không mở port bridge ra Public profile. Router/AP không được bật Client Isolation/AP Isolation cho thiết bị POS.

## 9. Backup và khôi phục an toàn

### Backup SQLite qua ứng dụng

Đăng nhập owner trên https://vpp.local:6688, vào Cài đặt -> Sao lưu & khôi phục -> Tạo bản sao lưu. Bản sao được tạo trên volume data của API, có checksum/metadata và được bảo vệ bằng instance secret. Sao chép bản backup ra lưu trữ mã hóa ngoài máy VPP theo lịch hằng ngày; kiểm tra khôi phục định kỳ trên máy thử.

Không lưu backup trong Git repository, không gửi vào chat/log, và không xóa volume data để “làm sạch”. Khôi phục sẽ thay thế dữ liệu hiện tại và khởi động lại API; luôn tạo một backup mới trước khi restore.

### Giữ volume và CA

- tdpos_data chứa SQLite và backup của ứng dụng.
- caddy_data chứa Local CA; mất volume này sẽ buộc phải cài lại CA trên mọi thiết bị.
- caddy_config chứa cấu hình runtime của Caddy.

Thực hiện backup volume bằng công cụ quản trị Docker/Windows đã được phê duyệt, lưu ra ổ mã hóa ngoài repository. Trước khi restore volume, dừng stack và xác nhận đúng COMPOSE_PROJECT_NAME; không dùng down -v như một thao tác backup/restore.

Giữ đồng bộ giữa backup và các giá trị HKDPLUS_INSTANCE_SECRET, HKDPLUS_INSTANCE_ID/.env; nếu đổi instance secret, các backup được mã hóa có thể không giải mã được.

## 10. Quy trình nghiệm thu sau reboot

1. Đăng nhập Windows; xác nhận Docker Desktop đã khởi động.
2. Xác nhận hai task TDPOS mDNS VPP và TDPOS Print Bridge đang chạy.
3. Gọi http://127.0.0.1:17650/health và https://vpp.local:6688/print-bridge/health với --ssl-no-revoke nếu đang kiểm tra bằng curl.exe.
4. Mở https://vpp.local:6688 trên điện thoại cùng Wi-Fi và xác nhận chứng chỉ đã được trust.
5. Tạo sản phẩm mẫu, tạo đơn bán hàng, thanh toán, chọn in hóa đơn.
6. Xác nhận K80 in đúng nội dung, không cắt vào dòng cuối và feed đủ sáu dòng.
7. Tắt Internet nhưng giữ LAN, lặp lại bước 3-6 để xác nhận offline thật.
8. Kiểm tra tồn kho sau bán hàng và tạo một backup từ Cài đặt.

## 11. Xử lý lỗi nhanh

| Triệu chứng | Kiểm tra và cách xử lý |
| --- | --- |
| /health local không kết nối | Kiểm tra Node/Task Scheduler, bridge.env, cổng 17650, và process cũ. Chạy foreground để xem lỗi. |
| Local OK nhưng /print-bridge/health lỗi | Kiểm tra Caddy gateway, extra_hosts, route handle_path, Docker Desktop và Windows Firewall. |
| 401 khi /test hoặc app không in | Token trong .env phải giống bridge.env; web image phải được build lại sau khi đổi VITE_PRINT_BRIDGE_TOKEN. |
| ECONNREFUSED tới máy in | Kiểm tra IP 192.168.2.244, port 9100, dây/Wi-Fi máy in và ping từ Windows. |
| In được nhưng cắt quá cao | Xác nhận /health có preCutFeedLines: 6; restart bridge sau khi đổi env; không chạy binary cũ. |
| Windows curl báo lỗi Schannel revocation | Dùng --ssl-no-revoke chỉ cho verification offline; cài trust Local CA thay vì dùng -k. |
| vpp.local không phân giải | Kiểm tra task mDNS/log, IP adapter, UDP 5353, multicast và AP isolation; thử IP LAN để tách lỗi DNS khỏi lỗi HTTPS. |
| Sau reboot không có URL | Đăng nhập Windows, bật Docker Desktop autostart, kiểm tra cả hai task và Last Run Result. |
| Trình duyệt báo Not Secure | Cài đúng root CA từ volume Caddy hiện tại, kiểm tra ngày giờ thiết bị và truy cập đúng vpp.local. |
| Restore không giải mã được | Dùng đúng instance secret/.env của bản backup và khôi phục trên đúng instance; không trộn dữ liệu production với profile SaaS PostgreSQL. |

## 12. Danh sách không được làm

- Không commit bridge.env, .env, token, private key, Local CA private material, SQLite production hoặc backup.
- Không mở TCP 17650, HTTPS 6688 hay mDNS ra Internet/port forwarding.
- Không dùng docker compose down -v trên instance đang có dữ liệu.
- Không chạy Print Bridge bằng token mẫu.
- Không chạy hai Task Scheduler advertiser/bridge cùng lúc cho cùng hostname/cổng.
- Không coi --ssl-no-revoke là cấu hình bảo mật ứng dụng; đây chỉ là workaround Schannel để xác minh trong LAN offline.
