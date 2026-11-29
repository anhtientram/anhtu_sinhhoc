// Bộ nhận diện thương hiệu & Thư viện hình ảnh 7 Chủ đề Sinh học 12
// Phát triển và sở hữu bởi Thầy Bạch Anh Tú

import { withBase } from "./api.js";

export const BRAND_ASSET_VERSION = "20261129-v24";

export const BRAND_INFO = {
  name: "SINH HỌC 12",
  subtitle: "HỆ THỐNG GIẢNG DẠY & ÔN TẬP",
  curriculum: "Chương trình Giáo dục phổ thông 2018",
  curriculumShort: "Chương trình GDPT 2018",
  author: "Thầy Bạch Anh Tú",
  copyrightLine1: "© 2026 SINH HỌC 12 – HỆ THỐNG GIẢNG DẠY & ÔN TẬP",
  copyrightLine2: "Phát triển và sở hữu bởi Thầy Bạch Anh Tú.",
  logoMarkUrl: () => withBase(`/brand/logo-mark.svg?v=${BRAND_ASSET_VERSION}`),
  logoMarkDarkUrl: () => withBase(`/brand/logo-mark-dark.svg?v=${BRAND_ASSET_VERSION}`),
  logoHorizontalDarkUrl: () => withBase(`/brand/logo-horizontal-dark.svg?v=${BRAND_ASSET_VERSION}`),
  logoHorizontalLightUrl: () => withBase(`/brand/logo-horizontal-light.svg?v=${BRAND_ASSET_VERSION}`),
  loginHeroBgUrl: () => withBase(`/brand/login-dna-hero.jpg?v=${BRAND_ASSET_VERSION}`),
};

export const TOPIC_VISUAL_LIBRARY = [
  {
    order: 1,
    slug: "co-so-phan-tu",
    title: "Cơ sở phân tử của hiện tượng di truyền và biến dị",
    tag: "DNA · RNA · Gene",
    image: "/brand/topics/topic-1.jpg",
    accent: "#107C78",
    keywords: ["phân tử", "phan tu", "dna", "rna", "gene", "chu-de-1"],
  },
  {
    order: 2,
    slug: "nhiem-sac-the",
    title: "Cấu trúc và chức năng của nhiễm sắc thể",
    tag: "Nhiễm sắc thể · Phân bào",
    image: "/brand/topics/topic-2.jpg",
    accent: "#0E7490",
    keywords: ["cấu trúc", "cau truc", "chromatin", "phân bào", "chu-de-2"],
  },
  {
    order: 3,
    slug: "di-truyen-mendel",
    title: "Di truyền học Mendel và di truyền học nhiễm sắc thể",
    tag: "Mendel · Quy luật di truyền",
    image: "/brand/topics/topic-3.jpg",
    accent: "#0F766E",
    keywords: ["mendel", "quy luật", "quy luat", "phép lai", "chu-de-3"],
  },
  {
    order: 4,
    slug: "di-truyen-nguoi",
    title: "Di truyền học người và di truyền y học",
    tag: "Phả hệ · Di truyền y học",
    image: "/brand/topics/topic-4.jpg",
    accent: "#115E59",
    keywords: ["người", "nguoi", "y học", "y hoc", "phả hệ", "chu-de-4"],
  },
  {
    order: 5,
    slug: "di-truyen-quan-the",
    title: "Di truyền quần thể",
    tag: "Vốn gene · Tần số allele",
    image: "/brand/topics/topic-5.jpg",
    accent: "#15803D",
    keywords: ["quần thể", "quan the", "vốn gene", "hardy", "chu-de-5"],
  },
  {
    order: 6,
    slug: "tien-hoa",
    title: "Tiến hóa",
    tag: "Chọn lọc tự nhiên · Hình thành loài",
    image: "/brand/topics/topic-6.jpg",
    accent: "#0D9488",
    keywords: ["tiến hóa", "tiến hoá", "tien hoa", "chọn lọc", "chu-de-6"],
  },
  {
    order: 7,
    slug: "sinh-thai-hoc",
    title: "Sinh thái học và môi trường",
    tag: "Hệ sinh thái · Chu trình vật chất",
    image: "/brand/topics/topic-7.jpg",
    accent: "#047857",
    keywords: ["sinh thái", "sinh thai", "môi trường", "moi truong", "chu-de-7"],
  },
];

export function getTopicVisualMeta(topicLike, fallbackIndex = 0) {
  if (!topicLike) {
    const idx = Math.max(0, Number(fallbackIndex) || 0) % TOPIC_VISUAL_LIBRARY.length;
    return TOPIC_VISUAL_LIBRARY[idx];
  }
  const orderNum = Number(topicLike.order_index || 0);
  if (orderNum >= 1 && orderNum <= TOPIC_VISUAL_LIBRARY.length) {
    return TOPIC_VISUAL_LIBRARY[orderNum - 1];
  }
  const hay = `${topicLike.id || ""} ${topicLike.title || ""}`.toLowerCase();
  for (const item of TOPIC_VISUAL_LIBRARY) {
    if (item.keywords.some((kw) => hay.includes(kw))) {
      return item;
    }
  }
  const numMatch = hay.match(/(?:chủ\s*đề|chu-de|topic)\s*[-_]?\s*(\d+)/i);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (n >= 1 && n <= TOPIC_VISUAL_LIBRARY.length) {
      return TOPIC_VISUAL_LIBRARY[n - 1];
    }
  }
  const idx = Math.max(0, Number(fallbackIndex) || 0) % TOPIC_VISUAL_LIBRARY.length;
  return TOPIC_VISUAL_LIBRARY[idx];
}

export function resolveTopicImageUrl(topicLike, fallbackIndex = 0) {
  if (topicLike && topicLike.banner_image) {
    return withBase(topicLike.banner_image);
  }
  const meta = getTopicVisualMeta(topicLike, fallbackIndex);
  return withBase(`${meta.image}?v=${BRAND_ASSET_VERSION}`);
}
