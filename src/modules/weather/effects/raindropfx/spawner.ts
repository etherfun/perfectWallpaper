// @ts-nocheck -- vendored third-party source (raindrop-fx MIT)，不做严格类型检查
import { Rect, vec2 } from "@sardinefish/zogra-renderer";
import { RainDrop } from "./raindrop";
import { randomJittered, JitterOption, randomInRect, randomRange } from "./random";
import { RaindropSimulator, SimulatorOptions } from "./simulator";

export class Spawner
{


    currentTime = 0;
    nextSpawn = 0;

    private simulator: RaindropSimulator;

    constructor(simulator: RaindropSimulator, options: SimulatorOptions)
    {

        this.simulator = simulator;
    }
    
    get interval() { return this.simulator.options.spawnInterval }
    get size() { return this.simulator.options.spawnSize }
    get spawnRect()
    {
        // 生成区向上扩出 spawnTopMargin × 视口高度：水珠可以从屏幕上缘**之外**开始生成、
        // 再滑进画面，而不是凭空出现在画面中间。原版生成区就等于视口，所以是"原地冒出"。
        // 只影响生成位置：视口本身（碰撞网格、越界判定）不变。
        const vp = this.simulator.options.viewport;
        const margin = this.simulator.options.spawnTopMargin;
        if (!(margin > 0))
            return vp;
        return new Rect(vec2(vp.min.x, vp.min.y), vec2(vp.size.x, vp.size.y * (1 + margin)));
    }

    update(dt: number): this
    {
        this.currentTime += dt;
        return this;
    }
    *trySpawn(): Iterable<RainDrop>
    {
        while (this.currentTime >= this.nextSpawn)
        {
            const size = randomRange(...this.size);
            const pos = randomInRect(this.spawnRect);
            this.nextSpawn += randomRange(...this.interval);
            yield new RainDrop(this.simulator, pos, size);
        }
        if (this.currentTime >= this.nextSpawn)
        {

        }
        return undefined;
    }
    spawn(pos: vec2, size: number, density = 1)
    {
        return new RainDrop(this.simulator, pos, size, density);
    }
}