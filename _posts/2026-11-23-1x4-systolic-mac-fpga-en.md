---
layout: post
title: "A 1×4 Systolic Array MAC Unit: From RTL to On-Board Verification"
date: 2026-11-23 22:33:00 +0800
categories: Project Records
tags: [脉动阵列]
image:
  path: /assets/img/posts/1x4-systolic-mac-fpga/cover.webp
  alt: On-board test on the DaVinci Pro development board, with the power light and LED0 lit
lang: en
permalink: /en/2026/11/23/1x4-systolic-mac-fpga/
---

## 1. Problem and Background

Two months into my first semester of university, I did a minimum-scale hardware exercise: a 1×4 systolic array multiply-accumulate unit. The architecture follows the classic systolic array from the textbooks (proposed by H. T. Kung in 1978, and also the core idea behind TPUs and NPUs); I used its smallest teaching-scale form for practice, and worked through the implementation from scratch in collaboration with Claude Code. Laying out a large 2D array directly tends to tangle dataflow problems together with routing congestion, so I first built this single 1×4 row — running the full chain of weight preload → x inflow → partial-sum handoff — before considering a larger scale.

The work proceeded in two steps: on 2026-11-08 I first ran through the front end locally with open-source tools (specification → Verilog → Python golden model cross-check → self-checking testbench → Yosys generic synthesis), and then added the FPGA board-level wrapper, timing closure, and on-board measurement. Before going to the board I set three acceptance criteria: all 4 preset test cases pass, Vivado implementation timing converges (Setup WNS >= 0), and all on-board UART messages pass. This post covers only the single 1×4 row; the full digital IC backend flow for a 2×2 array is in a separate post, and the 4×4 array is currently still at the finalized-specification stage — the boundaries are stated at the end.

The experiment and board environment are fixed as follows:
* **Development board**: Zhengdian Atom (ALIENTEK) DaVinci Pro development board (baseboard + CF7A100B core board, XC7A100T-FGG484-2), borrowed from senior 田伟龙 (Tian Weilong)
* **EDA and simulation tools**: Yosys (early generic synthesis); Vivado 2020.2; a Verilator self-checking bench (`tb_fpga_top.v` + `sim_main.cpp`) and Vivado XSim (`tb_wave.v`, waveform added on 2026-11-23)
* **Board session time and place**: 2026-11-14, RM lab

---

## 2. Core Principle: How the Two Data Chains Align Beats

The arithmetic of a 1×4 systolic array is direct:

$$y = W \cdot x = \sum_{i=0}^{3} w_i x_i$$

The dataflow uses a weight-stationary strategy: the 4 weights $w_0 \sim w_3$ are first loaded one by one into the 4 PEs and stay fixed, and the input vector $x_0 \sim x_3$ then flows through the array from left to right, one beat at a time.

The whole row can be fed continuously in natural order because of the speed difference between the two data chains inside `mac_pe`:
* **x forwarding chain**: each PE has only 1 register stage, advancing 1 PE per beat.
* **Partial-sum chain**: each PE has 2 register stages (`psum_mid` and `psum_out`), advancing 1 PE only every 2 beats — exactly half the speed of the x chain.

Precisely because the partial sum lingers 1 extra beat in each PE, by the time the partial sum computed from $x_0$ in PE0 reaches PE1, it meets $x_1$, which started 1 beat later but travels faster. The input side can therefore feed $x_0, x_1, x_2, x_3$ in order, back to back, with no extra skew-delay registers inserted externally.

In terms of timing beats, counting the beat that samples $x_0$ as beat 0, the whole-row latency is fixed at $\text{LAT}=2N=8$ ($N=4$). At beat 8, `done` goes high for 1 beat and `y_out` updates in sync; then `done` falls and `y_out` holds the current result until the next `done` arrives.

![systolic_row schematic: w_load, x_valid and data inputs on the left, 24-bit y_out and single-beat done on the right](/assets/img/posts/1x4-systolic-mac-fpga/vivado-schematic-dut.webp)

---

## 3. Three-Layer Architecture and Board Wrapper

The whole design is split into three layers of modules, wrapped layer by layer from the core to the board-level shell:
1. **`mac_pe`**: a single multiply-accumulate processing element, with widths fixed at `DATA_W=8` and `ACC_W=24`, unsigned arithmetic, containing a single-stage x register and a two-stage partial-sum pipeline.
2. **`systolic_row`**: instantiates $N=4$ `mac_pe` units in a row, loads the weights beat by beat in the order $w_0 \sim w_3$, and outputs `done` and `y_out`.
3. **`fpga_top`**: the FPGA board-level shell.

The development board has no ready-made bus interface — only buttons, LEDs, and a UART are available — so I wrapped it in a `fpga_top` layer that brings all control and observation out:
* **Button debounce**: counts 1,000,000 cycles at a 50MHz clock (20ms), filters out mechanical bounce, and produces a single-beat `key_press`.
* **Test-case state machine**: each button press switches to the next group of preset test vectors, automatically performing weight loading, activation input, and result latching.
* **UART messages and LED readout**: sends `CASEn: Y=value EXP=expected PASS/FAIL` strings out at 115200 baud (divider ratio 434), and simultaneously raises `led_pass` or `led_fail` to give a hardware-readable result.

### Key Code Snippets

The two-stage partial-sum pipeline in `rtl/mac_pe.v` (`psum_mid` and `psum_out`) is the key to the beat alignment of the whole design; the core register logic is as follows:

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

`fpga_top.v` contains a built-in constant table of 4 preset stimulus groups and expected values, bit-identical to the simulation golden file `golden_cases.vh`:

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

#### Table 1 Key design parameters (on-board measured values vs. simulation-scaled values)

| Parameter | On-board value | Simulation value | Notes |
|---|---|---|---|
| System clock | 50MHz (period 20ns, clk=R4) | Bench period 10ns | Constraint create_clock 20ns |
| UART divider CLKS_PER_BIT | 434 (≈115200 baud) | 16 | Source default 434 |
| Debounce DEBOUNCE_CYCLES | 1,000,000 (20ms) | 32 | Source default |
| Data width DATA_W / accumulator width ACC_W | 8/24 | Same | Unsigned multiply-accumulate |
| Pipeline latency LAT | 8 beats (x0 sampled → done) | Same | 2N, N=4 |

#### Table 2 Top-level pin assignments (checked against the Vivado I/O Ports report)

| Signal | Pin | Direction | Level | Bank |
|---|---|---|---|---|
| clk | R4 | IN | LVCMOS15 (1.5V) | 34 |
| key_n | T4 | IN | LVCMOS15 (1.5V) | 34 |
| led_fail | Y8 | OUT | LVCMOS15 (1.5V) | 34 |
| led_pass | V9 | OUT | LVCMOS15 (1.5V) | 34 |
| uart_txd | D17 | OUT | LVCMOS33 (3.3V) | 16 |

![Full top-level schematic after synthesis: 76 cells, 447 nets; the large block in the middle is systolic_row](/assets/img/posts/1x4-systolic-mac-fpga/vivado-schematic-full.webp)

![Vivado I/O Ports report: all 5 top-level pins Fixed, levels and banks consistent with the constraints](/assets/img/posts/1x4-systolic-mac-fpga/vivado-io-ports.webp)

---

## 4. Data and Verification: Simulation, Timing Closure, and On-Board Testing

### 4.1 Open-Source Front-End Verification and Board-Level Simulation (Yosys + Verilator + XSim)

Before wrapping the FPGA shell, on 2026-11-08 I first ran the front-end flow for the core modules (`systolic_row` + `mac_pe`) locally: I wrote a golden model in Python for independent cross-checking, the self-checking testbench passed all 4 directed cases (including full scale), and then generic synthesis with Yosys produced 1859 cells and 227 flip-flops, with no latches, no combinational loops, and no warnings; the flip-flop count matched the RTL register bit widths bit for bit.

After adding the `fpga_top` shell, the board-level test vectors likewise cover 4 boundary situations: regular increments, 8-bit full amplitude (255), a zero weight, and all-ones.

#### Table 3 The four preset test cases (constant table in the fpga_top.v source, bit-identical to golden_cases.vh)

| Case | W (w0..w3) | X (x0..x3) | Expected Y | Check |
|---|---|---|---|---|
| case0 | 4,3,2,1 | 8,7,6,5 | 70 | 32+21+12+5 |
| case1 | 255,255,255,255 | 255,255,255,255 | 260100 | 4×255×255 (full amplitude) |
| case2 | 3,7,0,10 | 1,4,9,2 | 51 | 3+28+0+20 (includes a zero weight) |
| case3 | 1,1,1,1 | 1,1,1,1 | 4 | All ones |

The Verilator self-checking bench compares the UART output character by character; the original output of `eda-fpga-prep/sim_result.log` is as follows:
> `TB RESULT: ALL PASS (4/4 cases, exact string match)`
> The four message lines are, in order, `CASE0: Y=70 EXP=70 PASS`, `CASE1: Y=260100 EXP=260100 PASS`, `CASE2: Y=51 EXP=51 PASS`, and `CASE3: Y=4 EXP=4 PASS`.

On 2026-11-23 I re-ran the complete case0 waveform with Vivado XSim (`tb_wave.v`), and the timeline matches segment by segment from left to right: at 1.0µs the button pulls low to trigger → at about 1.32µs debounce ends and `key_press` is produced → `w_load` loads the 4 weights in sequence → `x_valid` goes high and $x_0 \sim x_3$ are fed in consecutively → at about 1.46µs `done` goes high for 1 beat, `result_y` jumps to 70, and `led_pass` rises → afterwards `uart_txd` sends out the UART message frame by frame.

![XSim waveform (case0): debounce completes at about 1.32µs; when done goes high, result_y jumps to 70 and led_pass rises](/assets/img/posts/1x4-systolic-mac-fpga/fpga-waveform-case0.webp)
*(Note: this waveform image was captured on 2026-11-23 under scaled simulation parameters: CLKS_PER_BIT=16, DEBOUNCE_CYCLES=32, bench clock period 10ns.)*

### 4.2 Timing Closure: Look at the Path-Delay Composition First, Then Change the Implementation Strategy

On 2026-11-13 the first run of the default Vivado implementation failed timing: Setup WNS = -0.158ns, Setup TNS = -0.538ns, with 5 violating endpoints out of 764 checked endpoints.

Faced with violations, I didn't rush to change the RTL; I first took apart the worst path to look at its delay composition. The worst violating path runs from `result_y_reg` to `uart_data_reg`, with a total delay of 20.035ns:
* **Logic delay**: 6.549ns
* **Net delay**: 13.486ns
* **Fanout**: 25

Net delay accounts for more than 67% of the whole path. At root, the problem is that the 24-bit result register `result_y_reg` directly drives 25 loads — a high fanout — which stretches the wires during placement and routing; it has nothing to do with combinational logic depth.

Since the root cause lay in routing and fanout, I first chose the approach with the lowest change cost: without touching a single line of RTL, on 2026-11-14 I switched the Vivado implementation strategy directly to `Performance_ExplorePostRoutePhysOpt` and re-ran placement, routing, and physical optimization. After the re-run, Setup WNS was pulled from -0.158ns up to +0.049ns, and the violating endpoints were cleared to zero.

#### Table 4 Timing before and after closure (Vivado 2020.2, impl_1, final Route Design report)

| Metric | Before re-run (2026-11-13) | After re-run (2026-11-14) |
|---|---|---|
| Setup WNS | -0.158ns | +0.049ns |
| Setup TNS | -0.538ns | 0.000ns |
| Setup violating endpoints | 5/764 | 0/764 |
| Hold WHS | +0.149ns | +0.149ns |
| Hold violating endpoints | 0/764 | 0/764 |
| Pulse Width WPWS | — | 9.500ns (violations 0/330) |
| Conclusion line | Not converged | All user specified timing constraints are met |

![Route Design timing summary table: WNS = +0.049ns, violating endpoints 0/764, all constraints met](/assets/img/posts/1x4-systolic-mac-fpga/vivado-timing-summary-route.webp)

Opening the Device placement view, the whole 1×4 design occupies only a small patch of logic resources in the lower-right corner of the XC7A100T chip, and routing space is ample; so after switching to the physical-optimization strategy, the tool quickly squeezed the fanout and detours into the 20ns clock period.

![Device placement view: the small cyan cluster is this design's actual footprint, in the chip's lower-right region](/assets/img/posts/1x4-systolic-mac-fpga/vivado-device-layout.webp)

### 4.3 On-Board Measurement

On 2026-11-14, at the RM lab, I connected the board and programmed the bitstream. The download cable got stuck once along the way: the Digilent Adept runtime bundled with Vivado is incompatible with Win11, and the board would not connect at all; I traced the problem layer by layer down to the driver level before pinning down the cause, and upgrading the runtime fixed it.

Once programming worked, I powered up and pressed the on-board button repeatedly to trigger the 4 test cases; the 4 messages received by the serial assistant matched the expected values in Table 3 word for word — 4/4 passed on real hardware.

![2026-11-14, on-board session at the RM lab: the DaVinci Pro powered up and running, power light and LED0 lit](/assets/img/posts/1x4-systolic-mac-fpga/field-photo-20261114.webp)

---

## 5. Pitfalls, Boundaries, and What Comes Next

* **With timing violations, look at the composition before acting**: blindly inserting pipeline stages at the sight of negative slack easily wastes RTL edits and disrupts the original beat alignment. This time, after breaking out the 6.549ns of logic, 13.486ns of net delay, and the fanout of 25, physical optimization with `Performance_ExplorePostRoutePhysOpt` pulled the timing positive directly, and it passed without changing a line of code.
* **When the download cable won't connect, don't only check the cables**: if Vivado cannot connect to the board on Win11, the problem is not necessarily the board or the cable — this time it was the old Digilent Adept runtime bundled with Vivado being incompatible with the system, and only upgrading the runtime opened the path.
* **Simulation parameters must be scaled proportionally**: on the board, debounce waits 1,000,000 clock cycles (20ms) and the UART divider is 434; running XSim with the real parameters would stretch the waveform over tens of milliseconds and squeeze all the signals into a single line. In simulation I scaled debounce down to 32 cycles and the divider to 16, and the bench clock was 10ns rather than the board's 20ns, so times read off the plot must be converted to the bench's terms.
* **The numbers for the three scales must not be mixed**: the generic synthesis result from 2026-11-08, done with Yosys on the core modules (`systolic_row` + `mac_pe`) (1859 cells / 227 flip-flops), involved no process-library mapping, timing analysis, or placement and routing; the 76 Cells / 447 Nets shown in the Vivado top-level schematic are node counts of the top-level view; neither equals the slice resource usage after final placement and routing on the XC7A100T.
* **Flow and array boundaries**: this post goes as far as FPGA implementation and board bring-up; it does not include DRC/LVS sign-off from the ASIC flow (the 2×2 post is the one with the full open-source ASIC backend); the 4×4 array has so far only completed specification finalization, and has not yet entered RTL or on-board verification.
* **An honest note on missing on-site evidence**: regrettably, on the day of the board session, 2026-11-14, I only photographed the board and the laptop project screens; the programming-success dialog, the moment the on-board LEDs lit up, and a screenshot of the 4 lines of serial-assistant output were not saved separately at the time. I state this plainly here rather than fabricating screenshots after the fact.

In the end, this teaching-grade 1×4 array is still far from a real industrial-grade IC, but as a smallest runnable step, it let me walk the whole chain from RTL, simulation, and timing closure to FPGA bring-up. Afterwards I followed the same line and ran the 2×2 backend through with a fully open-source toolchain plus the SKY130 process library (see the other post for details); after mapping out the boundaries of the hardware ecosystem, the main line from here switches to AI Infra and CUDA operator optimization — a toolchain that is open-source and gives faster feedback — and I will keep writing down what I learn and putting out what I have done.

---

## 6. References

* **Zhengdian Atom (ALIENTEK) DaVinci Pro official example projects**: pin assignments reference `10_flow_led`, `19_uart_loopback`, and the button examples; the pin-by-pin checklist is in the repository's `eda-fpga-prep/PART_AND_PINS.md`.
* **Project code and simulation logs**: [github.com/lingquan11/systolic-mac-1x4](https://github.com/lingquan11/systolic-mac-1x4) (public repository, containing `rtl/mac_pe.v`, `rtl/systolic_row.v`, `fpga_top.v`, `tb_fpga_top.v`, `sim_result.log`).
