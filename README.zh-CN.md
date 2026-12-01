# OPLL Workbench

[English](README.md)

在浏览器里编写 Yamaha YM2413／Konami VRC7 寄存器、编辑 FM 音色、演奏和观察 VGM 播放。每个声部有独立示波器，寄存器位图和钢琴键盘会随播放更新。

## 启动

安装 Node.js 24 或 26 后，在项目目录运行以下命令，再打开终端显示的本地地址。

```powershell
npm.cmd ci
npm.cmd run dev
```

## 演奏与检查

- 点「启用音频」或直接按演奏键。V 是 C4，左右 Shift 分别是 F3、C5。YM2413 节奏模式用空格踩底鼓，另外四种鼓用方向键。
- 寄存器位图显示各地址最后写入的值。点位元可切换该位，也可以选中地址后提交十六进制字节。寄存器可导入或导出 JSON，VGM 播放时导出的是当前现场。
- 选定声部即可查看音色参数。内置音色只读。在设置中选「始终显示自定义音色」，可以随时编辑共享音色。控件旁会显示可用的快捷键。
- 音色、VOL 和 SUS 各有「全部」按钮，可将当前值应用到所选芯片的所有旋律通道。节奏模式下，批量应用 VOL 也会更新五个鼓的衰减。

## 设置和播放

总音量可在 0%–200% 之间调节，默认 100%。200% 时混音信号的振幅翻倍，超过满幅的采样会硬削波。设置支持 A4 调音（默认 440 Hz）、示波器窗口（2–100 ms，默认 11.6 ms）、Operator 显示方式和中英文切换。浏览器自动保存这些偏好、手动选中的芯片和两种芯片各自的寄存器状态。重开页面会清除发声位。

两个 Operator 的包络图共用横轴，范围自动包含预览按住时间和可发声的释放尾段。虚线标记预览松键的时刻。预览按住时长会保存，手动输入的横轴上限只用到包络改变或页面刷新为止。

VGM 播放器以每秒 44,100 个采样为单位，按文件中的时钟和等待命令驱动第一颗 YM2413 或 VRC7。A4 设置影响新弹的音及播放时的音名显示。停止播放后恢复手动寄存器状态。

## 构建和测试

```powershell
npm.cmd test
npm.cmd run build
```

网页使用预编译的 `public/emu2413.wasm`。如果修改了原生封装，可以用 [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-29) 的 Clang 重新构建。

```powershell
node scripts/build-wasm.mjs D:\path\to\wasi-sdk-29
```

[emu2413](https://github.com/digital-sound-antiques/emu2413/tree/01e190e16480cc957ac9895100884aaba39ca2bc) 的源码和 MIT 许可位于 `vendor/emu2413`。界面展示的预置音色参数来自同一份源码的音色表。
