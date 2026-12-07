/**
 * 跨专栏的策展型阅读路径。
 *
 * `items` 通过文章 id（内容集合主键）引用，而不是 slug 或标题：改名或调整
 * 标题时 id 的变更会被构建期校验直接暴露，不会出现静默丢项。渲染前由
 * `resolveTopics` 解析为真实文章。
 *
 * id 由文件名派生并做小写归一，例如 `JS基础.md` 的 id 是 `js基础`，
 * `TCP、TLS与网络链路.md` 保留原大小写为 `TCP、TLS与网络链路`。
 * 新增条目时以构建报错中列出的可用 id 为准。
 *
 * 专题顺序即首页与实际展示顺序，取前 3 个进入首页。
 */
export type TopicItem = {
  /** 文章 id（内容集合主键）。 */
  id: string;
  /** 这一篇在路径中的定位，一句话说明为什么读它。 */
  note?: string;
};

export type Topic = {
  /** 路由参数，英文短标识。 */
  slug: string;
  title: string;
  description: string;
  items: TopicItem[];
};

export const topics: Topic[] = [
  {
    slug: "interview",
    title: "面试专题",
    description: "从语言基础到网络与设计原则的一条复习路径，按依赖顺序排列。",
    items: [
      { id: "js基础", note: "原型链与作用域是所有手写题的底子" },
      { id: "闭包和高阶函数", note: "闭包的形成条件与内存影响" },
      { id: "this、call和apply", note: "绑定规则的优先级" },
      { id: "对象与类", note: "new、继承与 this 的执行顺序" },
      { id: "手写new", note: "把原型四步拆开写一遍" },
      { id: "面向对象的javascript", note: "原型模式与封装" },
      { id: "类型全解", note: "unknown 与 any 的边界" },
      { id: "HTTP协议与缓存", note: "强缓存与协商缓存的判定顺序" },
      { id: "TCP、TLS与网络链路", note: "握手次数与 TLS 版本差异" },
    ],
  },
];
