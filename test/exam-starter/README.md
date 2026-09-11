# 架构师面试上机测试 - 考试材料包

## 包含内容

```
exam-starter/
├── exam-01/                    # 题目一：统一网关与异构服务适配
│   ├── docker-compose.yml
│   ├── backend_a/              # 模拟后端 A (XML)
│   ├── backend_b/              # 模拟后端 B (JSON)
│   ├── backend_c/              # 模拟后端 C (JSON + 延迟)
│   ├── gateway/
│   │   ├── gateway.py          # ← 考生在此编码
│   │   └── gateway_reference.py  # 参考实现（考官用）
│   ├── test/
│   │   └── test_query.py       # 自动评分脚本
│   ├── run_exam.sh             # 一键运行评分
│   └── README.md
│
├── exam-02/                    # 题目二：大规模数据并行处理调度器
│   ├── docker-compose.yml
│   ├── worker/                 # 模拟 Worker 节点
│   ├── scheduler/
│   │   ├── scheduler.py        # ← 考生在此编码
│   │   └── scheduler_reference.py  # 参考实现（考官用）
│   ├── test/
│   │   └── test_scheduler.py   # 自动评分脚本
│   ├── run_exam.sh             # 一键运行评分
│   └── README.md
│
└── README.md                   # 本文件
```

## 考前准备

### 考官准备
1. 将 `exam-starter.zip` 上传到考试分发服务器
2. 确认每个考生的笔记本电脑已安装 Docker Desktop
3. 准备好评分表格

### 考生准备
1. 安装 Docker Desktop 并确认能正常运行
2. 安装任意代码编辑器（VS Code, PyCharm 等）
3. 安装 Python 3.8+（用于本地调试，可选）

## 考试流程

| 时间 | 环节 |
|------|------|
| 0-5 分钟 | 考生解压材料，启动 Docker |
| 5-40 分钟 | 编码（两题各 35-40 分钟） |
| 40-45 分钟 | 自检与提交 |
| 45-60 分钟 | 考官运行评分脚本，当场出分并提问 |

## 快速启动（考官验证用）

### 题目一
```bash
cd exam-01
docker-compose up -d --build
# 等待服务就绪后运行评分
bash run_exam.sh
```

### 题目二
```bash
cd exam-02
docker-compose up -d --build worker_1 worker_2 worker_3 worker_4
# 等待 Worker 就绪后运行调度器和评分
bash run_exam.sh
```

## 评分说明

- 每题满分 100 分，及格线 60 分
- 评分脚本自动检测，输出具体扣分项
- 参考实现 (`*_reference.py`) 仅供考官参考，不可发给考生

## 注意事项

1. `gateway.py` 和 `scheduler.py` 是考生需要完成的骨架文件
2. `*_reference.py` 是参考实现，**不要发给考生**
3. 三个后端和 Worker 的代码不可修改
4. 所有依赖通过 Docker 构建，无需额外安装
