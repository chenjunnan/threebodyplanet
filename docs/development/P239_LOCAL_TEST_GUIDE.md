# 本地 Game 性能取证

进入场景后点击设置中的「性能诊断」，或者在 Game URL 中加入 `diagnostics=1`。打开「归档环境与恒星 → 渲染诊断」，等待云图、地形和 Shader 加载后按原路线操作，最后点击「导出性能报告」。报告记录最近 120 秒内的原始帧、异步 GPU 查询、浏览器长任务和科学 API 时间。GPU 查询不可用时会显示状态。事件到 JS 渲染提交只是输入延迟的代理量。报告内的显存数值只估算列出的纹理。

使用「控制变量测试」逐项选中要关闭的效果。每次只改一个开关，并保持世界、时刻、相机、画质和实际分辨率相同。详细模式默认开启全部原画质能力。可用开关以 Game 表单为准。

具备 Playwright Chromium 和解包后的正式科学归档时，从仓库目录执行：

```bash
PYTHONPATH=src python tools/p239/benchmark.py /tmp/p239-a07 --scene A07 --wait-cloud
PYTHONPATH=src python tools/p239/benchmark.py /tmp/p239-a07-no-shadow --scene A07 --wait-cloud --disable cloud-self-shadow
```

工具默认使用有窗口的浏览器。每轮只打开一个浏览器，输出逐帧 CSV、JSON 和真实截图。参数 `--root` 指定归档目录，`--viewport` 指定视口尺寸，实际内部尺寸以 JSON 为准。用 `--help` 查看画质、分辨率、科学时刻、机位、预热和观测时长选项。可用 `--headless` 在自动化主机运行，结果仍取决于浏览器实际分配的设备。记录本机 GPU 型号、驱动、浏览器设置及显示分辨率，并检查 JSON 中实际后端和渲染器。

要检查实际 15 分钟游戏过程，可用 `--monitor-minutes 15 --repeats 1 --show-ui` 启动有窗口的会话，按地表、低空、穿云、轨道和返地顺序操作，期间切换画质及世界。工具每 90 秒保存一份诊断窗口。世界切换到目录时会单独标记。对同一显卡的不同后端比较，可运行 `python tools/p239/compare_backends.py 报告1.json 报告2.json`。申请 WebGPU 兼容对照时使用 `--backend webgpu --no-compute --require-active`。开启 Compute 时移除 `--no-compute`。实际后端应与请求一致后再做性能对照。
