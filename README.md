# OPLL Workbench

在浏览器里写 Yamaha YM2413／Konami VRC7 寄存器、编辑 FM 音色、演奏和观察 VGM 播放。合成使用项目内预编译的 emu2413 WebAssembly，音频线程和 VGM 时间线固定为 44,100 Hz。

## 启动

需要 Node.js 24 或 26 LTS。在项目目录运行以下命令，然后用 Edge 打开终端显示的本地地址。

```powershell
npm.cmd ci
npm.cmd run dev
```

点“启用音频”或直接按演奏键。V 是 C4，左右 Shift 分别是 F3、C5。YM2413 节奏模式用右 Ctrl 和四个方向键打鼓。寄存器位图显示已执行的写入。点位元可切换该位，选中地址后也可提交整个十六进制字节。

数字行和 QWERTY 行的快捷键显示在控件旁。字母行作用于选中的调制器或载波。手动写入可在“时钟设置”里选择即时执行或等待下一个 NTSC／PAL 帧边界。VGM 保留原始等待时间和时钟，播放第一个 YM2413／VRC7 芯片的声部。曲目暂停时可以检查现场，停止后恢复手动编辑的寄存器值。

## 构建和测试

```powershell
npm.cmd test
npm.cmd run build
```

开发和构建网页使用已编译的 `public/emu2413.wasm`。如需修改原生封装，可用 [WASI SDK](https://github.com/WebAssembly/wasi-sdk/releases/tag/wasi-sdk-29) 的 Clang 重新构建。

```powershell
node scripts/build-wasm.mjs D:\path\to\wasi-sdk-29
```

[emu2413](https://github.com/digital-sound-antiques/emu2413/tree/01e190e16480cc957ac9895100884aaba39ca2bc)（MIT）原始源码及许可位于 `vendor/emu2413`。薄封装只负责复用原始合成、采集声部和读取包络状态。
