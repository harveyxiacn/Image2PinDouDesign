import { describe, expect, it } from "vitest";
import { dropWhiteRing, isWhiteFamily } from "../lib/whiteRing";

// K = H7 黑，W = H2 白，Y = A5 金黄，. = 空
const KEY: Record<string, string | null> = { ".": null, K: "H7", W: "H2", Y: "A5", w: "H1", G: "H9" };
const grid = (rows: string[]) => rows.map((r) => [...r].map((ch) => KEY[ch]));
const show = (m: Array<Array<string | null>>) => m.map((r) => r.map((c) => (c === null ? "." : Object.entries(KEY).find(([, v]) => v === c)![0])).join(""));

describe("isWhiteFamily", () => {
  it("白 / 象牙 / 米灰白算白色系，浅灰 / 灰 / 奶黄不算", () => {
    for (const c of ["H1", "H2", "H12", "H19", "H18"]) expect(isWhiteFamily(c)).toBe(true);
    for (const c of ["H9", "H3", "H7", "A2", "A5", null]) expect(isWhiteFamily(c)).toBe(false);
  });
});

describe("dropWhiteRing", () => {
  it("一圈白豆贴着黑色轮廓：去掉白圈，轮廓和图案不动", () => {
    const g = grid([
      ".......",
      ".WWWWW.",
      ".WKKKW.",
      ".WKYKW.",
      ".WKKKW.",
      ".WWWWW.",
      "......."
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(16);
    expect(r.removed).toEqual({ H2: 16 });
    expect(show(r.matrix)).toEqual([
      ".......",
      ".......",
      "..KKK..",
      "..KYK..",
      "..KKK..",
      ".......",
      "......."
    ]);
    expect(r.before.dark).toBe(0);
    expect(r.darkShareAfter).toBe(1);
    expect(g[1][1]).toBe("H2"); // 不改传入的矩阵
  });

  it("轮廓围住的白色（眼睛 / 高光 / 身体）不动", () => {
    const g = grid([
      ".........",
      ".WWWWWWW.",
      ".WKKKKKW.",
      ".WKWWWKW.",
      ".WKWYWKW.",
      ".WKWWWKW.",
      ".WKKKKKW.",
      ".WWWWWWW.",
      "........."
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(24);
    expect(show(r.matrix)[3]).toBe("..KWWWK..");
    expect(show(r.matrix)[4]).toBe("..KWYWK..");
  });

  it("白色边缘后面没有深色轮廓：保留", () => {
    const g = grid([
      ".......",
      ".WWWWW.",
      ".WYYYW.",
      ".WYYYW.",
      ".WWWWW.",
      "......."
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(0);
    expect(show(r.matrix)).toEqual(show(g));
  });

  it("白色人物贴着白圈（同色连成一片）：整块保留", () => {
    const g = grid([
      "........",
      ".WWWWWW.",
      ".WWWWWW.",
      ".WWWWWW.",
      ".WWKKWW.",
      ".WWWWWW.",
      "........"
    ]);
    expect(dropWhiteRing(g).total).toBe(0);
  });

  it("两格厚的白圈整个去掉", () => {
    const g = grid([
      "..........",
      ".WWWWWWWW.",
      ".WWWWWWWW.",
      ".WWKKKKWW.",
      ".WWKYYKWW.",
      ".WWKKKKWW.",
      ".WWWWWWWW.",
      ".WWWWWWWW.",
      ".........."
    ]);
    const r = dropWhiteRing(g);
    expect(show(r.matrix)).toEqual([
      "..........",
      "..........",
      "..........",
      "...KKKK...",
      "...KYYK...",
      "...KKKK...",
      "..........",
      "..........",
      ".........."
    ]);
    expect(r.total).toBe(44);
  });

  it("白圈贴着网格边缘：网格以外也算外面", () => {
    const g = grid([
      "WWWWWW.",
      "WKKKKW.",
      "WKYYKW.",
      "WKKKKW.",
      "WWWWWW."
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(18);
    expect(show(r.matrix)[0]).toBe(".......");
    expect(show(r.matrix)[1]).toBe(".KKKK..");
  });

  it("轮廓有一格缺口、白色想漏进图案：缺口那一格不算“畅通”，里面的白不动", () => {
    const g = grid([
      ".........",
      ".WWWWWWW.",
      ".WKKWKKW.",
      ".WKWWWKW.",
      ".WKWWWKW.",
      ".WKWWWKW.",
      ".WKKKKKW.",
      ".WWWWWWW.",
      "........."
    ]);
    const r = dropWhiteRing(g);
    // 外圈去掉 23 格；缺口格 (2,4) 只有一格宽（两边是轮廓），不当作通道；缺口外面那一格 (1,4) 后面连着没走到的白，留下当作“前沿”；里面 3×3 的白完全不动
    expect(r.total).toBe(23);
    expect(show(r.matrix)[1]).toBe("....W....");
    expect(show(r.matrix)[2]).toBe("..KKWKK..");
    expect(show(r.matrix)[3]).toBe("..KWWWK..");
    // 再跑一遍什么也不会多吃（不会一次次往里啃）
    expect(dropWhiteRing(r.matrix).total).toBe(0);
  });

  it("凹处（两腿之间、手臂和身体之间）两格宽的白也算外圈", () => {
    const g = grid([
      "............",
      ".WWWWWWWWWW.",
      ".WKKKWWKKKW.",
      ".WKKKWWKKKW.",
      ".WKKKWWKKKW.",
      ".WKKKKKKKKW.",
      ".WWWWWWWWWW.",
      "............"
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(34); // 上下各 10 + 左右各 4 + 凹处 2×3
    expect(show(r.matrix)[2]).toBe("..KKK..KKK..");
    expect(show(r.matrix)[1]).toBe("............");
  });

  it("轮廓三面围着的一大块白（图案自己的白色翅膀，一侧开口通到外面）：不动", () => {
    const g = grid([
      "...........",
      ".KKKKKKKKK.",
      ".KWWWWWWWW.",
      ".KWWWWWWWW.",
      ".KWWWYWWWW.",
      ".KWWWWWWWW.",
      ".KWWWWWWWW.",
      ".KWWWWWWWW.",
      ".KKKKKKKKK.",
      "..........."
    ].map((r, i) => (i >= 2 && i <= 7 ? r.slice(0, 10) + "." : r)));
    expect(dropWhiteRing(g).total).toBe(0);
  });

  it("一大片白（离轮廓很远的背景）不算圈，哪怕边上有轮廓", () => {
    const rows = Array.from({ length: 14 }, (_, y) => Array.from({ length: 14 }, (_, x) => (x >= 5 && x <= 8 && y >= 5 && y <= 8 ? "K" : x === 0 || y === 0 ? "." : "W")).join(""));
    expect(dropWhiteRing(grid(rows)).total).toBe(0);
  });

  it("零星几格白（不成圈）不动", () => {
    const g = grid([
      ".........",
      "..WWW....",
      ".KKKKKK..",
      ".KYYYYK..",
      ".KKKKKK..",
      "........."
    ]);
    expect(dropWhiteRing(g).total).toBe(0);
  });

  it("斜着走的一格厚外圈（轮廓是阶梯形）也能去掉", () => {
    const g = grid([
      "...........",
      "...WWWWWW..",
      "..WKKKKKKW.",
      ".WKYYYYYKW.",
      "WKYYYYYYKW.",
      "WKYYYYYKW..",
      ".WKKKKKW...",
      "..WWWWW...."
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBeGreaterThanOrEqual(15);
    expect(show(r.matrix).join("")).not.toContain("W");
    expect(dropWhiteRing(r.matrix).total).toBe(0);
  });

  it("整图铺满（没有外面）：什么都不动", () => {
    const g = grid([
      "WWWWWWW",
      "WWKKKWW",
      "WWKYKWW",
      "WWKKKWW",
      "WWWWWWW"
    ]);
    const r = dropWhiteRing(g);
    expect(r.total).toBe(0);
    expect(show(r.matrix)).toEqual(show(g));
  });

  it("只有零星空白、其余是整片白背景：不当成白圈", () => {
    const rows = Array.from({ length: 12 }, (_, y) => Array.from({ length: 16 }, (_, x) => (x >= 6 && x <= 9 && y >= 4 && y <= 7 ? "K" : "W")).join(""));
    rows[0] = "." + rows[0].slice(1);
    expect(dropWhiteRing(grid(rows)).total).toBe(0);
  });

  it("浅灰（H9，常用作阴影）不算白圈", () => {
    const g = grid([
      ".......",
      ".GGGGG.",
      ".GKKKG.",
      ".GKYKG.",
      ".GKKKG.",
      ".GGGGG.",
      "......."
    ]);
    expect(dropWhiteRing(g).total).toBe(0);
  });

  it("不同白色号各算各的：H1 圈和 H2 圈分别统计", () => {
    const g = grid([
      ".......",
      ".wwwww.",
      ".wKKKw.",
      ".wKYKw.",
      ".wKKKw.",
      ".wwwww.",
      "......."
    ]);
    expect(dropWhiteRing(g).removed).toEqual({ H1: 16 });
  });

  it("幂等：处理过的结果再处理不再变化；空矩阵 / 单格也不出错", () => {
    const g = grid([
      ".........",
      ".WWWWWWW.",
      ".WWKKKKWW",
      ".WWKYYKWW",
      ".WWKKKKWW",
      ".WWWWWWW.",
      "........."
    ]);
    const a = dropWhiteRing(g);
    const b = dropWhiteRing(a.matrix);
    expect(b.total).toBe(0);
    expect(b.matrix).toEqual(a.matrix);
    expect(dropWhiteRing([]).total).toBe(0);
    expect(dropWhiteRing([[null]]).total).toBe(0);
    expect(dropWhiteRing([["H2"]]).total).toBe(0);
  });

  describe("第二遍（扫尾）", () => {
    const stamp = (g: string[][], y0: number, x0: number, art: string[]) => art.forEach((r, dy) => [...r].forEach((ch, dx) => { g[y0 + dy][x0 + dx] = ch; }));
    const canvas = (rows: number, cols: number) => Array.from({ length: rows }, () => Array.from({ length: cols }, () => "."));
    // 20×20 的人物：黑色轮廓 + 外面一圈白（76 格）
    const MAIN = Array.from({ length: 20 }, (_, y) => Array.from({ length: 20 }, (_, x) => (y === 0 || y === 19 || x === 0 || x === 19 ? "W" : y === 1 || y === 18 || x === 1 || x === 18 ? "K" : "Y")).join(""));
    const run = (g: string[][]) => dropWhiteRing(grid(g.map((r) => r.join(""))));

    it("(a) 已确认有外圈：后面不是深色、悬在外面的白色小圈也去掉", () => {
      const g = canvas(24, 40);
      stamp(g, 1, 1, MAIN);
      stamp(g, 3, 25, ["WWWWW", "WYYYW", "WYYYW", "WYYYW", "WWWWW"]); // 黄色小岛外一圈白，后面没有黑
      const r = run(g);
      expect(r.second).toBe(16);
      expect(r.total).toBe(76 + 16);
      expect(show(r.matrix).join("").includes("W")).toBe(false);
      expect(dropWhiteRing(r.matrix).total).toBe(0); // 幂等
    });

    it("(b) 已确认有外圈：两部分之间 4 格宽、通到外面的白色窄缝也去掉；里面封闭的白不动", () => {
      const g = canvas(24, 44);
      stamp(g, 1, 1, MAIN);
      stamp(g, 2, 25, ["KKKKKKKK", "KKWWWWKK", "KKWWWWKK", "KKWWWWKK"]);
      stamp(g, 2, 35, ["KKKKK", "KWWWK", "KWYWK", "KWWWK", "KKKKK"]); // 封闭的白（眼睛）
      const r = run(g);
      expect(r.second).toBe(12);
      const art = show(r.matrix);
      expect(art[3].slice(25, 33)).toBe("KK....KK");
      expect(art[5].slice(35, 40)).toBe("KWWWK");
      expect(dropWhiteRing(r.matrix).total).toBe(0);
    });

    it("没有确认外圈（第一遍去得太少）：第二遍什么也不做", () => {
      const g = canvas(10, 20);
      stamp(g, 1, 2, ["KKKKKKKK", "KKWWWWKK", "KKWWWWKK", "KKWWWWKK"]);
      stamp(g, 3, 12, ["WWWWW", "WYYYW", "WYYYW", "WYYYW", "WWWWW"]);
      const r = run(g);
      expect(r.total).toBe(0);
      expect(r.second).toBe(0);
    });
  });
});
