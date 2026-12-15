---
layout: post
title: "JAX #43471工程复盘：用float32 histogram统计整数tile id引发的舍入漏计与跳行缺陷"
date: 2026-12-15 10:30:00 +0800
categories: 项目实录
tags: [开源]
---

2026年12月15日，我向jax-ml/jax提交的PR #43471合入主干，修复了Issue #43465。生产代码改动很小：把一行基于float32的`jnp.histogram`换成`jnp.bincount`。但缺陷很典型——小规模输入下完全隐蔽，分块规模上升到数千量级后，浮点分箱边界的舍入误差把离散整数id推入相邻分箱，底层矩阵乘法静默跳过部分数据行。

PR基本信息：[jax-ml/jax #43471](https://github.com/jax-ml/jax/pull/43471)，标题`[jax] megablox: count tile visits with bincount instead of float32 histogram`，1个commit，修改2个文件，新增46行、删除8行。

---

## 一、问题与背景

Pallas的TPU算子库里有一套Megablox分组矩阵乘法实现，源码在`jax/experimental/pallas/ops/tpu/megablox/gmm.py`。启动计算前，`make_group_metadata`根据各分组大小算出分块级调度计划，决定计算网格每一步处理哪个分组、访问哪个数据块。

输入矩阵m维总行数为`m`，按块大小`tm`切成`tiles_m`个tile，编号0到`tiles_m - 1`。分组边界不保证与分块边界对齐：每个分块默认至少访问1次；若某非空分组从分块内部非首行起始，该分块被两个分组共享，必须额外访问1次。`make_group_metadata`统计每个分块的总访问次数`tile_visits`，再展开成`group_ids`、`m_tile_ids`和总有效调度块数`num_tiles`。

问题是：`tiles_m`较大时，靠近末尾的共享分块访问次数少算1次。那个从分块内部起始的分组，在调度表里没有针对自己起始分块的记录，它落在这个分块内的所有行在gmm和tgmm中被静默跳过，不抛异常、不报形状错误。CPU上取`tiles_m`为6000、7000、10000，构造从分块`tiles_m - 2`内部起始的分组，漏访问100%稳定复现。

---

## 二、核心原理

原代码先算各分组起始行所在分块`group_offsets[:-1] // tm`，用布尔掩码排除两类分组——刚好从分块首行起始的（已计入基础访问）和空分组——把它们的id替换为哨兵值`tiles_m`，然后统计：

```python
partial_tile_ids = jnp.where(
    partial_tile_mask, tiles_m, group_offsets[:-1] // tm
)

tile_visits = (
    jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))[0]
    + 1
)
```

`partial_tile_ids`全是精确离散整数，问题出在最后一步用float32的`jnp.histogram`统计。参数`bins=tiles_m`、`range=(0, tiles_m - 1)`意味着长度`tiles_m - 1`的区间被均分成`tiles_m`个bin，每箱理论宽度不是1，而是：

$$\Delta = \frac{\mathrm{tiles}_m - 1}{\mathrm{tiles}_m} = 1 - \frac{1}{\mathrm{tiles}_m}$$

第$k$箱左边界$e_k = k - k/\mathrm{tiles}_m$，右边界$e_{k+1} = k + 1 - (k+1)/\mathrm{tiles}_m$。取复现用例的$k = \mathrm{tiles}_m - 2$，右边界理论值为$(\mathrm{tiles}_m - 2) + 1/\mathrm{tiles}_m$，与整数$k$只差$1/\mathrm{tiles}_m$。

| tiles_m | k | 所在区间 | float32的1 ULP | 0.5 ULP | 1/tiles_m | 舍入后右边界 |
|---|---|---|---|---|---|---|
| 6000 | 5998 | [4096, 8192) | 1/2048 | 1/4096 | 1/6000 | 5998.0 |
| 7000 | 6998 | [4096, 8192) | 1/2048 | 1/4096 | 1/7000 | 6998.0 |
| 10000 | 9998 | [8192, 16384) | 1/1024 | 1/2048 | 1/10000 | 9998.0 |

三档的偏移量都小于0.5 ULP，右边界在float32就近舍入下坍缩成整数`tiles_m - 2`。按左闭右开规则，整数id不再严格小于右边界，被当前分箱拒绝，转而命中下一箱左端点、错归入`tiles_m - 1`箱。结果：共享分块少算1次、末尾分块多算1次。此外边界往哪侧舍入还隐式依赖编译器如何生成浮点代码，给离散调度引入编译脆弱性。

---

## 三、实现或推导

输入本来就是非负整数，彻底的修复不是升浮点精度，而是换整数域原语`jnp.bincount`：

```diff
-  tile_visits = (
-      jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))[0]
-      + 1
-  )
+  tile_visits = jnp.bincount(partial_tile_ids, length=tiles_m) + 1
```

三处核对：`bincount`以整数值本身作桶索引，输出形状固定`(tiles_m,)`，不涉及浮点转换与边界比较，`tiles_m`再大也不漂移；哨兵值`tiles_m`被`length=tiles_m`上界丢弃，与原`range`过滤严格等价，上游掩码不用动；注释补了防回退说明并修正原注释`tile_m`笔误，邻近TODO不动，不混入无关重构。

---

## 四、数据与验证

原有`GroupedMatmulTest`依赖TPU、无TPU直接skip，这也是缺陷潜伏的原因之一。但`make_group_metadata`只是张量运算生成调度计划，可在CPU独立执行。我新增`MakeGroupMetadataTest`，参数化6000、7000、10000三档，`tm=1024`，切分点落在分块`tiles_m - 2`正中间，构造两个非零分组。

三层断言：定向断言`(1, tile)`在调度集合中（漏访恢复）；总步数守恒`n == tiles_m + 1`；全局分块多重集精确等于`0..tiles_m-1`外加1次共享分块。单靠总步数抓不住错位（一减一加抵消），三项配合才锁死契约。

本地CPU实测：三档改前全部失败、改后全部通过。边界如实声明：未运行TPU kernel测试；正文按规范披露AI辅助并由本人核查。

---

## 五、踩坑与边界

1. 类型域与问题域对齐：不用浮点区间算子统计离散整数id。有界非负整数计数无条件用`bincount`这类整数原语。
2. 替换原语时哨兵路径做等价验证：正常输入数对不够，隐式过滤语义必须逐一核实。
3. 解耦控制面与数据面测试：调度逻辑拆出CPU单元测试，无TPU也能覆盖`tiles_m=10000`的极端规模。
4. 回归测试锁全局不变量，不只测出错那一点。
5. 诚实边界：测了什么、没测什么同样写清。

评审往返：评论0条、行内线程0条，1个commit一次通过。2026-12-14 23:10:57Z提交，维护者jakevdp于2026-12-15 01:17:09Z批准（"Looks great, thanks!"），01:35:30Z由copybara-service[bot]合入。改动范围小、正文讲清机理与哨兵等价、CPU测试可直接跑、未覆盖边界坦白交底，省去了反复确认的沟通成本。

---

## 六、参考来源

- PR：https://github.com/jax-ml/jax/pull/43471
- Issue：https://github.com/jax-ml/jax/issues/43465
