# 北京公共交通等车程面与干饭指南（起点：北京大学东门）

**在线交互地图（GitHub Pages）**：https://jerton.github.io/pku-eat/

基于真实北京路网、全网地铁（27 条线路、411 座车站，含 3/12/17/18/19 号线）与 1,286 条日间有向地面公交线路，计算从 **北京大学东门**（或北京任意指定坐标/地铁站）出发的 **15 / 30 / 45 / 60 分钟真实公共交通等车程面（Isochrone）**，并整合 40 家 2025/2026 点评必吃榜、米其林与中关村 ART PARK 大融城人气餐厅的精确门到门通勤路线。

- **允许方式**：步行（冬季 4.3 km/h，北大东门 2.6 km 内走真实 OSM 步行街网）+ 北京地铁 + 地面公交
- **严格禁用**：共享单车（冬季太冷）、私家车、打车

![北京公共交通等车程面与今晚必吃餐厅总览](output/pku_east_gate_isochrone.png)

## 网页功能亮点
- **零后端纯静态单文件**：Leaflet 与离线北京环路矢量底图全部内联，默认高德中文底图（GCJ-02 米级精确对齐），支持浅色/深色双主题
- **渐进披露现代 UI**：悬浮磨砂抽屉 + 防重叠地图标牌 + 点击卡片/标牌展开带北京地铁官方色标的纵向换乘时间轴
- **全城任意点点击算路**：点击北京地图任意空白处，即时给出从北京大学东门出发的步行+地铁+公交换乘方案
- **多场景对比与 GIS 导出**：一键切换晚高峰/平峰、仅地铁/仅公交/纯步行面积对比，并支持导出标准 WGS-84 GeoJSON

## 本地复现与换起点重算

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 拉取并缓存高德地铁 + OSM 北京公交/路网数据，默认重算北京大学东门
python run_isochrone.py

# 切换为北京任意其他地铁站出发
python run_isochrone.py --station 五道口
python run_isochrone.py --station 国贸 --profile offpeak

# 启动本地实时算路服务
python run_isochrone.py --serve --port 8765

# 运行自动化测试
pytest -v
```
