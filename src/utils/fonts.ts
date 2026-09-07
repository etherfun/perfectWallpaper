/**
 * 字体相关工具
 */

/**
 * 解析用户输入的字体列表（`;` 分隔）为 CSS font-family 值。
 * 含空格且未加引号的字体名自动补双引号；空片段过滤掉。
 * 返回空字符串表示输入无有效字体。
 */
export function parseFontFamilyList(input: string): string {
    return input
        .split(';')
        .map((font: string) => {
            const trimmedFont = font.trim();
            if (
                trimmedFont.includes(' ') &&
                !trimmedFont.startsWith('"') &&
                !trimmedFont.startsWith("'")
            ) {
                return `"${trimmedFont}"`;
            }
            return trimmedFont;
        })
        .filter(font => font !== '')
        .join(', ');
}
