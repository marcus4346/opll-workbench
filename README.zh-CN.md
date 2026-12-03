# OPLL Workbench

[English](README.md)

在浏览器里编写 Yamaha YM2413／Konami VRC7 寄存器、编辑 FM 音色、演奏和观察 VGM 播放。每个声部有独立示波器，寄存器位图和钢琴键盘会随播放更新。

## 启动

安装 Git 和 Node.js 24 或 26 后，在项目目录运行以下命令，再打开终端显示的本地地址。首次克隆也可以用 `git clone --recurse-submodules` 一并取得 emu2413。

```powershell
git submodule update --init
npm.cmd ci
npm.cmd run dev
```

## 静态部署

运行 `npm run build`，将整个 `dist/` 目录通过 HTTPS 发布。服务器只负责提供静态文件。浏览器在访问者的设备上运行 WebAssembly 模拟器、读取本地 VGM 文件，并通过其音频输出设备发声。Node.js 用于构建和本机预览。

本机验证构建时，运行 `npm run preview` 后打开 `http://127.0.0.1:4173/`。浏览器允许通过本机回环地址的 HTTP 使用 AudioWorklet，通过远程主机名或局域网 IP 访问时需要 HTTPS。直接用 `file://` 打开 `dist/index.html` 可能会被浏览器阻止加载应用模块。

## 演奏与检查

- 点「启用音频」或直接按演奏键。V 默认对应 C4，左右 Shift 分别对应 F3、C5。用 **−1** 和 **+1** 移动一个自然音级，用 **−8** 和 **+8** 移动一个八度。V 的音高可在 C0 到 C8 之间调整并自动保存。YM2413 节奏模式用空格踩底鼓，另外四种鼓用方向键。
- 寄存器位图显示各地址最后写入的值。点位元可切换该位，也可以选中地址后提交十六进制字节。寄存器可导入或导出 JSON，VGM 播放时导出的是当前现场。
- 每个示波器都有通道开关。禁用时清除该通道的独立发声位，并屏蔽手动与 VGM 的独立触发。发声位清除后由芯片自然播放释放尾音。节奏模式下，只要共用 `0x27` 或 `0x28` KEY 的两只鼓有一只启用，该 KEY 就可以同时触发两只鼓。浏览器分别保存 YM2413 和 VRC7 的开关状态，YM2413 前六路在旋律和节奏模式下共用。
- 选定声部即可查看音色参数。内置音色只读。在设置中选「始终显示自定义音色」，可以随时编辑共享音色。控件旁会显示可用的快捷键。
- 音色、VOL 和 SUS 各有「全部」按钮，可将当前值应用到所选芯片的所有旋律通道。节奏模式下，批量应用 VOL 也会更新五个鼓的衰减。

## 设置和播放

总音量可在 0%–200% 之间调节，默认 100%。200% 时混音信号的振幅翻倍，超过满幅的采样会硬削波。设置支持 A4 调音（默认 440 Hz）、示波器窗口（2–100 ms，默认 11.6 ms）、Operator 显示方式和中英文切换。浏览器自动保存这些偏好、手动选中的芯片和两种芯片各自的寄存器状态。重开页面会清除发声位。

两个 Operator 的包络图共用横轴，范围自动包含预览按住时间和可发声的释放尾段。虚线标记预览松键的时刻。预览按住时长会保存，手动输入的横轴上限只用到包络改变或页面刷新为止。

VGM 播放器以每秒 44,100 个采样为单位，按文件中的时钟和等待命令驱动第一颗 YM2413 或 VRC7。A4 设置影响新弹的音及播放时的音名显示。停止播放后保留最后的芯片和模式，恢复该芯片的手动参数，并清除发声位。

## 构建和测试

```powershell
npm.cmd test
npm.cmd run build
```

网页使用预编译的 `public/emu2413.wasm`。如果修改了原生封装，可以用 [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-29) 的 Clang 重新构建。

```powershell
node scripts/build-wasm.mjs D:\path\to\wasi-sdk-29
```

根目录的 `emu2413/` 子模块锁定上游源码版本，WASM 和界面展示的预置音色都来自这个版本。静态包附有 `emu2413-LICENSE.txt`。[上游 C 源码](https://github.com/digital-sound-antiques/emu2413/blob/01e190e16480cc957ac9895100884aaba39ca2bc/emu2413.c) · [头文件](https://github.com/digital-sound-antiques/emu2413/blob/01e190e16480cc957ac9895100884aaba39ca2bc/emu2413.h) · [随包 MIT 许可](public/emu2413-LICENSE.txt)
