# 北京公共交通等车程面与干饭指南（起点：北京大学东门）

**在线交互地图（GitHub Pages）**：https://jerton.github.io/pku-eat/

基于真实北京路网、全网地铁（27 条线路、411 座车站，含 3/12/17/18/19 号线）与 1,286 条日间有向地面公交线路，计算从 **北京大学东门**（或北京任意指定坐标/地铁站）出发的 **15 / 30 / 45 / 60 分钟真实公共交通等车程面（Isochrone）**，整合 **47 家「桐胃选」亲自品鉴美食清单** 与 **54 家北京精选餐厅**（涵盖宝藏小馆、驻京办、老北京烟火、中关村 ART PARK 大融城新店等），给出精确的门到门通勤时间与换乘路线。

- **允许方式**：步行（冬季 4.3 km/h，北大东门 2.6 km 内走真实 OSM 步行街网）+ 北京地铁 + 地面公交
- **严格禁用**：共享单车（冬季太冷）、私家车、打车

![北京公共交通等车程面与今晚必吃餐厅总览](output/pku_east_gate_isochrone.png)

## 「桐胃选」与高德收藏夹导入

`my_restaurants.json` 保存了「桐胃选」分组的个人实测餐厅清单（含实拍缩略图与高德 GCJ-02 坐标），支持通过命令行或网页端继续增补与同步：

```bash
# 从高德收藏夹导出文件批量导入并重算精准路线（支持 JSON / MapBridge v2 / CSV / KML / GeoJSON / 单店链接）
python import_amap_favorites.py 你的高德收藏导出文件.json --rebuild

# 仅导入指定收藏夹分组
python import_amap_favorites.py amap_favs.json --folder 桐胃选 --rebuild
```

也可以在网页端切换到 **「★ 桐胃选」** 直接拖入导出文件、粘贴单店链接/坐标、或在地图选点添加；点击 **导出 JSON** 覆盖仓库根目录的 `my_restaurants.json` 后运行 `python run_isochrone.py`，即可将更新编译到 `index.html`。

## 本地复现与换起点重算

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 首次本地复现：拉取并缓存高德地铁 + OSM 公交/步行路网，默认重算北京大学东门
python run_isochrone.py

# （可选）同步拉取离线北京环路底图与周边 OSM 餐厅 POI
python fetch_map_assets.py && python run_isochrone.py

# 切换为北京任意其他地铁站出发
python run_isochrone.py --station 五道口
python run_isochrone.py --station 国贸 --profile offpeak

# 启动本地实时算路服务（支持地图任意点服务端精确 Dijkstra 算路）
python run_isochrone.py --serve --port 8765

# 运行自动化测试
pytest -v
```

## 项目结构

- `transit_config.py` / `geo_utils.py` / `transit_graph.py` / `isochrone_engine.py`：北京多模式公共交通有向图、WGS-84 ↔ GCJ-02 互转、等车程面计算与精确换乘算路引擎
- `restaurants_db.py` / `dining_spots.py` / `my_restaurants.json` / `import_amap_favorites.py` / `dining_analyzer.py`：精选餐厅库、「桐胃选」个人清单、多格式高德收藏夹导入器与批量算路评估
- `ui/` & `visualizer_html.py` / `visualizer_png.py`：前端交互界面源码与单文件 HTML / 静态总览图编译器
- `index.html` / `images/` / `assets/` / `output/`：零后端纯静态发布产物（GitHub Pages 入口、菜品图片、离线 Leaflet 与 GeoJSON）
- `tests/test_isochrone.py`：坐标精度、交通方式约束、通勤耗时合理性、高德导入器与产物完整性自动化测试
