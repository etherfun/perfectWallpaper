import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [vue()],
    resolve: {
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
        },
    },
    test: {
        globals: false,
        environment: 'node',
        include: ['tests/**/*.test.ts'],
        setupFiles: ['./tests/setup.ts'],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'html'],
            include: [
                'src/utils/color.ts',
                'src/utils/string.ts',
                'src/utils/webgl-math.ts',
                'src/utils/markdown.ts',
                'src/utils/logger.ts',
                'src/utils/playback.ts',
                'src/utils/tool.ts',
                // 以下路径历史上少了 modules/ 前缀，导致 coverage 静默不收集
                'src/modules/player_control/color/colorUtils.ts',
                'src/modules/systemMonitor/api/formatters.ts',
                'src/modules/systemMonitor/ui/renderer.ts',
                'src/modules/dockbar/storage.ts',
                'src/modules/dockbar/configApply.ts',
                'src/modules/dockbar/renderer.ts',
                'src/modules/dockbar/iconCache.ts',
                'src/modules/slide/transition.ts',
                'src/utils/helpers.ts',
                'src/modules/version/simple-markdown.ts',
            ],
            exclude: ['src/utils/config/**', 'src/utils/elementManager/**'],
        },
    },
});
