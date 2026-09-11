"""
参考实现 - 大规模数据并行处理调度器（仅供验证测试脚本，考生不可见）
"""

import asyncio
import aiohttp
import json
import os
import time

WORKERS = [
    "http://worker_1:5000",
    "http://worker_2:5000",
    "http://worker_3:5000",
    "http://worker_4:5000",
]

TOTAL_TILES = 1000
MAX_RETRIES = 2
OUTPUT_DIR = "output"
OUTPUT_FILE = os.path.join(OUTPUT_DIR, "result_summary.json")


def generate_tile_ids():
    """生成瓦片 ID 列表: T0001 ~ T1000"""
    return [f"T{i:04d}" for i in range(1, TOTAL_TILES + 1)]


async def process_tile(session, worker_url, tile_id):
    """向指定 Worker 发送处理请求"""
    url = f"{worker_url}/process"
    try:
        async with session.post(url, json={"tile_id": tile_id}, timeout=aiohttp.ClientTimeout(total=10)) as resp:
            data = await resp.json()
            if resp.status == 200 and data.get("status") == "done":
                return tile_id, data["result"], True
            else:
                return tile_id, None, False
    except Exception as e:
        print(f"  [ERROR] 处理 {tile_id} 失败: {e}")
        return tile_id, None, False


async def worker_task(worker_url, task_queue, results, failed):
    """Worker 协程：循环从队列取任务"""
    async with aiohttp.ClientSession() as session:
        while True:
            tile_id = await task_queue.get()
            if tile_id is None:
                task_queue.task_done()
                break

            tid, result, success = await process_tile(session, worker_url, tile_id)
            if success:
                results[tid] = result
            else:
                failed.append(tid)

            task_queue.task_done()


async def run_batch(tile_ids, results, failed):
    """运行一批任务"""
    task_queue = asyncio.Queue()
    for tid in tile_ids:
        await task_queue.put(tid)

    # 为每个 Worker 发送 None 作为结束标记
    for _ in WORKERS:
        await task_queue.put(None)

    tasks = [
        asyncio.create_task(worker_task(url, task_queue, results, failed))
        for url in WORKERS
    ]

    await task_queue.join()
    await asyncio.gather(*tasks)


async def run_scheduler():
    """主调度流程"""
    os.makedirs(OUTPUT_DIR, exist_ok=True)

    tile_ids = generate_tile_ids()
    results = {}
    failed = []

    print(f"开始处理 {len(tile_ids)} 个瓦片...")

    # 第一轮：处理所有瓦片
    await run_batch(tile_ids, results, failed)
    print(f"第一轮完成: 成功 {len(results)}, 失败 {len(failed)}")

    # 重试失败的任务
    for retry in range(MAX_RETRIES):
        if not failed:
            break

        retry_ids = failed.copy()
        failed = []
        print(f"重试第 {retry + 1} 轮: {len(retry_ids)} 个瓦片")
        await run_batch(retry_ids, results, failed)
        print(f"重试完成: 成功 {len(results)}, 剩余失败 {len(failed)}")

    # 写入结果
    summary = {
        "total": TOTAL_TILES,
        "success": len(results),
        "failed": len(failed),
        "results": results,
    }

    with open(OUTPUT_FILE, "w") as f:
        json.dump(summary, f, indent=2)

    print(f"\n结果已写入: {OUTPUT_FILE}")
    print(f"  总计: {summary['total']}")
    print(f"  成功: {summary['success']}")
    print(f"  失败: {summary['failed']}")


if __name__ == "__main__":
    start_time = time.time()
    asyncio.run(run_scheduler())
    elapsed = time.time() - start_time
    print(f"\n总耗时: {elapsed:.2f} 秒")
