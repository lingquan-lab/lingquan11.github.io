---
layout: post
title: "A 1×4 Systolic Array MAC Unit: From RTL to FPGA Board Verification"
date: 2026-11-23 22:33:00 +0800
categories: Project Records
tags: [脉动阵列]
image:
  path: /assets/img/posts/1x4-systolic-mac-fpga/cover.webp
  alt: Hardware test on the DaVinci Pro development board, with the power LED and LED0 lit
lang: en
permalink: /en/2026/11/23/1x4-systolic-mac-fpga/
---

## 1. Problem and Background

Two months into my first semester of college, I built a minimal hardware project: a 1×4 systolic array multiply-accumulate (MAC) unit. The architecture comes from H. T. Kung's classic 1978 textbook systolic array, the same core structure behind modern TPUs and NPUs. I picked the smallest toy size to learn on and built it from scratch with Claude Code. Jumping straight to a large 2D array tangles dataflow bugs up with routing congestion, so I built a single 1×4 row first to get weight preloading, `x` streaming, and partial-sum forwarding working end to end before scaling up.

The work ran in two stages. On 2026-11-08, I completed the front-end flow locally with open-source tools (spec → Verilog → Python golden model cross-check → self-checking testbench → Yosys generic synthesis), and then added the FPGA board wrapper, timing closure, and hardware testing. Before flashing the board, I set three acceptance criteria: all 4 preset test cases pass in simulation, Vivado implementation meets timing (`Setup WNS >= 0`), and all UART test reports from the board pass. This post covers only the 1×4 row. The full open-source ASIC backend run for a 2×2 array is documented in a separate post, and the 4×4 version stops at a frozen specification for now.

Hardware and tool setup:
* **Development board**: ALIENTEK (Zhengdian Atom) DaVinci Pro (baseboard + CF7A100B core board, XC7A100T-FGG484-2), borrowed from Tian Weilong, an upperclassman
* **EDA and simulation tools**: Yosys (initial generic synthesis); Vivado 2020.2; a Verilator self-checking testbench (`tb_fpga_top.v` + `sim_main.cpp`) and Vivado XSim (`tb_wave.v`, waveform captured on 2026-11-23)
* **Hardware test session**: 2026-11-14, RM Lab

---

## 2. Core Principle: Cycle Alignment Across Two Data Paths

A 1×4 systolic row computes a 4-element dot product:

$$y = W \cdot x = \sum_{i=0}^{3} w_i x_i$$

The array uses a weight-stationary dataflow: the four weights $w_0$ through $w_3$ preload into the four PEs one per cycle and stay fixed, while the input vector $x_0$ through $x_3$ streams left to right, one element per cycle.

Inputs can stream back to back in natural order because the two paths inside `mac_pe` advance at different rates:
* **Activation (`x`) forwarding path**: 1 register stage per PE, so `x` advances one PE every cycle.
* **Partial-sum path**: 2 register stages per PE (`psum_mid` and `psum_out`), so the partial sum advances one PE every 2 cycles, half the speed of `x`.

Because each partial sum spends an extra cycle inside every PE, the partial sum computed from $x_0$ in PE0 reaches PE1 on the exact cycle as $x_1$, which entered the row one cycle later but travels twice as fast. That lets the input port accept $x_0, x_1, x_2, x_3$ on consecutive cycles with no external skew registers.

Counting the cycle that samples $x_0$ as cycle 0, end-to-end row latency is fixed at $\text{LAT}=2N=8$ cycles ($N=4$). On cycle 8, `done` pulses high for one cycle while `y_out` latches the new sum; `done` then deasserts and `y_out` holds its value until the next `done` pulse.

![systolic_row schematic: w_load, x_valid and data inputs on the left, 24-bit y_out and 1-cycle done on the right](/assets/img/posts/1x4-systolic-mac-fpga/vivado-schematic-dut.webp)

---

## 3. Three-Layer Architecture and Board Wrapper

The RTL is organized into three module layers, from the inner PE out to the board wrapper:
1. **`mac_pe`**: a single unsigned MAC processing element (`DATA_W=8`, `ACC_W=24`) containing a 1-stage `x` register and a 2-stage partial-sum pipeline.
2. **`systolic_row`**: chains $N=4$ `mac_pe` instances in a row, shifts weights $w_0$ through $w_3$ in one per cycle, and drives `done` and `y_out`.
3. **`fpga_top`**: the board-level FPGA wrapper.

With no host bus available in this setup, only push-buttons, LEDs, and UART were exposed, so I added an `fpga_top` wrapper to handle stimulus and readout on-chip:
* **Button debounce**: counts 1,000,000 cycles at 50 MHz (20 ms) to filter contact bounce and emit a 1-cycle `key_press` pulse.
* **Test-case state machine**: each button press advances to the next preset test vector, preloads weights, streams activations, and latches the result.
* **UART report and LED readout**: transmits `CASEn: Y=value EXP=expected PASS/FAIL` strings at 115200 baud (clock divider 434) and drives `led_pass` or `led_fail` for direct visual readout on the board.

### Key Code Snippets

The two-stage partial-sum pipeline (`psum_mid` and `psum_out`) in `rtl/mac_pe.v` aligns cycle timing across the row:

```verilog
wire [2*DATA_W-1:0] prod = x_in * w_reg;

// x forwarding and two-stage multiply-accumulate, updated every edge
always @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
        x_out    <= {DATA_W{1'b0}};
        psum_mid <= {ACC_W{1'b0}};
        psum_out <= {ACC_W{1'b0}};
    end else begin
        x_out    <= x_in;
        psum_mid <= psum_in + prod;
        psum_out <= psum_mid;
    end
end
```

`fpga_top.v` embeds a constant table of the 4 preset stimulus vectors and expected outputs, bit-identical to `golden_cases.vh` in simulation:

```verilog
localparam [127:0] CASE_W = {
    8'd1, 8'd1, 8'd1, 8'd1,                     // case3
    8'd3, 8'd7, 8'd0, 8'd10,                    // case2
    8'd255, 8'd255, 8'd255, 8'd255,             // case1
    8'd4, 8'd3, 8'd2, 8'd1                      // case0
};
localparam [127:0] CASE_X = {
    8'd1, 8'd1, 8'd1, 8'd1,                     // case3
    8'd1, 8'd4, 8'd9, 8'd2,                     // case2
    8'd255, 8'd255, 8'd255, 8'd255,             // case1
    8'd8, 8'd7, 8'd6, 8'd5                      // case0
};
localparam [95:0] CASE_Y = {
    24'd4,                                      // case3
    24'd51,                                     // case2
    24'd260100,                                 // case1
    24'd70                                      // case0
};
```

### Key Parameters and Pin Assignments

#### Table 1. Key design parameters (board hardware vs. scaled simulation)

| Parameter | Board value | Simulation value | Notes |
|---|---|---|---|
| System clock | 50 MHz (20 ns period, clk=R4) | Testbench period 10 ns | Constraint `create_clock` 20 ns |
| UART divider `CLKS_PER_BIT` | 434 (≈115200 baud) | 16 | RTL default 434 |
| Debounce `DEBOUNCE_CYCLES` | 1,000,000 (20 ms) | 32 | RTL default |
| Data width `DATA_W` / accumulator width `ACC_W` | 8 / 24 | Same | Unsigned MAC |
| Pipeline latency `LAT` | 8 cycles (`x0` sampled → `done`) | Same | `2N`, `N=4` |

#### Table 2. Top-level pin assignments (verified against Vivado I/O Ports report)

| Signal | Pin | Direction | I/O Standard | Bank |
|---|---|---|---|---|
| clk | R4 | IN | LVCMOS15 (1.5V) | 34 |
| key_n | T4 | IN | LVCMOS15 (1.5V) | 34 |
| led_fail | Y8 | OUT | LVCMOS15 (1.5V) | 34 |
| led_pass | V9 | OUT | LVCMOS15 (1.5V) | 34 |
| uart_txd | D17 | OUT | LVCMOS33 (3.3V) | 16 |

![Post-synthesis top-level schematic: 76 cells and 447 nets, with systolic_row in the center](/assets/img/posts/1x4-systolic-mac-fpga/vivado-schematic-full.webp)

![Vivado I/O Ports report: all 5 top-level pins marked Fixed, with I/O standards and banks matching constraints](/assets/img/posts/1x4-systolic-mac-fpga/vivado-io-ports.webp)

---

## 4. Data and Verification: Simulation, Timing Closure, and Board Testing

### 4.1 Open-Source Front-End Verification and Board-Level Simulation (Yosys + Verilator + XSim)

Before adding the FPGA wrapper, I ran the core modules (`systolic_row` + `mac_pe`) through a local open-source front-end flow on 2026-11-08. A self-checking testbench verified all 4 directed cases (including full-scale inputs) against an independent Python golden model. Generic synthesis in Yosys produced 1859 cells and 227 flip-flops with zero latches, combinational loops, or warnings, matching the RTL register widths bit for bit.

With `fpga_top` added, the board-level vectors cover the same four cases: sequential values, 8-bit full scale (255), a zero weight, and all ones.

#### Table 3. Four preset test cases (`fpga_top.v` constant table, bit-identical to `golden_cases.vh`)

| Case | W (w0..w3) | X (x0..x3) | Expected Y | Check |
|---|---|---|---|---|
| case0 | 4,3,2,1 | 8,7,6,5 | 70 | 32+21+12+5 |
| case1 | 255,255,255,255 | 255,255,255,255 | 260100 | 4×255×255 (full scale) |
| case2 | 3,7,0,10 | 1,4,9,2 | 51 | 3+28+0+20 (includes a zero weight) |
| case3 | 1,1,1,1 | 1,1,1,1 | 4 | All ones |

The Verilator self-checking testbench checks the UART output character by character. `eda-fpga-prep/sim_result.log` records:
> `TB RESULT: ALL PASS (4/4 cases, exact string match)`
> The four message lines are, in order, `CASE0: Y=70 EXP=70 PASS`, `CASE1: Y=260100 EXP=260100 PASS`, `CASE2: Y=51 EXP=51 PASS`, and `CASE3: Y=4 EXP=4 PASS`.

On 2026-11-23, I captured the full `case0` waveform in Vivado XSim (`tb_wave.v`). Reading left to right: `key_n` pulls low at 1.0 µs → debounce finishes around 1.32 µs and emits `key_press` → `w_load` shifts in the 4 weights → `x_valid` asserts while $x_0$ through $x_3$ stream in on consecutive cycles → around 1.46 µs `done` pulses high for 1 cycle, `result_y` updates to 70, and `led_pass` asserts → `uart_txd` then shifts out the UART report frame by frame.

![XSim waveform (case0): debounce finishes around 1.32µs; when done pulses high, result_y updates to 70 and led_pass asserts](/assets/img/posts/1x4-systolic-mac-fpga/fpga-waveform-case0.webp)
*(Note: waveform captured on 2026-11-23 under scaled simulation parameters: `CLKS_PER_BIT=16`, `DEBOUNCE_CYCLES=32`, and a 10 ns testbench clock period.)*

### 4.2 Timing Closure: Break Down Path Delay Before Changing Strategy

On 2026-11-13, the initial Vivado implementation run under default settings failed timing: Setup WNS = -0.158 ns and Setup TNS = -0.538 ns, with 5 failing endpoints out of 764 checked endpoints.

Instead of editing RTL right away, I inspected the worst failing path. It ran from `result_y_reg` to `uart_data_reg` with a total delay of 20.035 ns:
* **Logic delay**: 6.549 ns
* **Net delay**: 13.486 ns
* **Fanout**: 25

Net delay accounted for more than 67% of the path. The bottleneck was not combinational logic depth: the 24-bit result register `result_y_reg` directly drove a fanout of 25, stretching wire lengths during placement and routing.

Because routing and fanout caused the violation, I tried the lowest-cost fix first. On 2026-11-14, without touching a line of RTL, I switched the Vivado implementation strategy to `Performance_ExplorePostRoutePhysOpt` and re-ran placement, routing, and post-route physical optimization. Setup WNS improved from -0.158 ns to +0.049 ns, and failing endpoints dropped to zero.

#### Table 4. Timing before and after closure (Vivado 2020.2, `impl_1`, final Route Design report)

| Metric | Before re-run (2026-11-13) | After re-run (2026-11-14) |
|---|---|---|
| Setup WNS | -0.158 ns | +0.049 ns |
| Setup TNS | -0.538 ns | 0.000 ns |
| Setup failing endpoints | 5/764 | 0/764 |
| Hold WHS | +0.149 ns | +0.149 ns |
| Hold failing endpoints | 0/764 | 0/764 |
| Pulse Width WPWS | — | 9.500 ns (violations 0/330) |
| Timing status | Timing not met | All user specified timing constraints are met |

![Route Design timing summary table: WNS = +0.049ns, failing endpoints 0/764, all constraints met](/assets/img/posts/1x4-systolic-mac-fpga/vivado-timing-summary-route.webp)

In Vivado's Device view, the entire 1×4 design occupies only a small cluster of logic in the lower-right corner of the XC7A100T, leaving plenty of routing space. Once post-route physical optimization was enabled, Vivado quickly pulled the high-fanout nets inside the 20 ns clock period.

![Device placement view: the small cyan cluster in the lower-right corner is this design's footprint](/assets/img/posts/1x4-systolic-mac-fpga/vivado-device-layout.webp)

### 4.3 Hardware Testing on the Board

On 2026-11-14, I connected the board in the RM Lab and programmed the bitstream. JTAG programming hit one snag: the older Digilent Adept runtime bundled with Vivado 2020.2 is incompatible with Windows 11, so the board refused to connect. Tracing the failure down to the USB driver layer pointed to the runtime, and upgrading Digilent Adept fixed it.

Once the bitstream loaded, I powered the board up and stepped through all 4 test cases with the push-button. All 4 lines printed in the serial terminal matched Table 3 character for character: 4/4 passed on real hardware.

![2026-11-14 hardware test session at the RM Lab: DaVinci Pro powered and running, with power LED and LED0 lit](/assets/img/posts/1x4-systolic-mac-fpga/field-photo-20261114.webp)

---

## 5. Pitfalls, Boundaries, and Next Steps

* **Inspect path delay breakdown before editing RTL**: adding pipeline registers at the first sign of negative slack wastes RTL changes and risks breaking cycle alignment in a systolic datapath. Breaking the critical path into 6.549 ns of logic delay, 13.486 ns of net delay, and a fanout of 25 showed that routing was the real culprit, and `Performance_ExplorePostRoutePhysOpt` closed timing without changing a line of code.
* **Check the JTAG driver stack, not just the cable**: when Vivado fails to detect a board on Windows 11, the cable or board may be fine. Here the outdated Digilent Adept runtime bundled with Vivado caused the failure, and updating the runtime restored JTAG access.
* **Scale long counters in simulation, and track the timebase**: hardware debounce waits 1,000,000 cycles (20 ms) and the UART divider is 434. Running XSim at hardware counts would stretch the capture across tens of milliseconds and crush active transitions into an unreadable line. I scaled debounce to 32 cycles and the divider to 16 in simulation, with a 10 ns testbench clock rather than the board's 20 ns clock, so waveform timestamps must be read on the 10 ns simulation timebase.
* **Do not mix cell counts from different abstraction levels**: the 2026-11-08 Yosys generic synthesis count on `systolic_row` + `mac_pe` (1859 cells, 227 flip-flops) had no target library mapping, STA, or place-and-route; the 76 Cells and 447 Nets shown on Vivado's top-level schematic count top-level view nodes; neither equals post-route slice utilization on the XC7A100T.
* **Flow and array boundaries**: this post stops at FPGA implementation and board verification, with no ASIC DRC/LVS sign-off (covered in the separate 2×2 open-source ASIC backend post). The 4×4 array has a frozen specification only and has not entered RTL implementation or board testing.
* **Missing lab captures**: during the 2026-11-14 lab session, I photographed the running board and laptop project window, but did not separately save screenshots of Vivado's programming-complete dialog, the LED transition itself, or the 4 output lines in the serial terminal. Stating that gap plainly here rather than recreating screenshots after the fact.

This toy 1×4 array is still far from a production IC, but as a minimal working design it took me through the full loop from RTL, simulation, and timing closure to FPGA board bring-up. Afterward, I ran a 2×2 array through an open-source SKY130 ASIC backend toolchain (documented in a separate post). Having seen firsthand where the open-source hardware ecosystem stops, I am shifting my main focus to AI infrastructure and CUDA kernel optimization, where the toolchain is open and feedback loops are much faster. I will keep writing down what I learn and publishing what I build.

---

## 6. References

* **ALIENTEK (Zhengdian Atom) DaVinci Pro official example projects**: pin assignments were checked against `10_flow_led`, `19_uart_loopback`, and the push-button examples; the pin-by-pin checklist is in `eda-fpga-prep/PART_AND_PINS.md` in the repository.
* **Project code and simulation logs**: [github.com/lingquan11/systolic-mac-1x4](https://github.com/lingquan11/systolic-mac-1x4) (public repository containing `rtl/mac_pe.v`, `rtl/systolic_row.v`, `fpga_top.v`, `tb_fpga_top.v`, and `sim_result.log`).
