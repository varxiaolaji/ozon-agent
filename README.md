# 鸥赞智能体

1688 商品 → Ozon 俄语套图的六阶段链路：采集、理解、Ozon 参考分析、规划、生成、校验。

## 内容

| 路径 | 说明 |
| :--- | :--- |
| `dist/ouzan-client-setup.exe` | 单文件客户端（自解压），解压后运行 `install.ps1` |
| `dist/ouzan-client.zip` | 同内容的 zip |
| `dist/使用说明.md` | 安装、依赖、启动与常见问题 |
| `results/1007830885913/` | 完整处理结果，各文件作用见该目录 `README.md` |

## 快速开始

```powershell
./install.ps1
& "$env:LOCALAPPDATA\OuzanClient\start-ouzan.ps1"
& "$env:LOCALAPPDATA\OuzanClient\bin\dreamina-canvas.exe" auth login
```

浏览器打开 `http://127.0.0.1:59777/?token=...`，新建会话选「鸥赞智能体」。
