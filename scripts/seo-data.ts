// Entry bundled by scripts/prerender.mjs (via esbuild) so the build step reads the
// exact same content and schema builders the React app uses.
export { SITE, PAGE_SEO, canonicalFor, organizationSchema, homeSchema } from '../src/data/site';
export { COURSE_REGISTRY, getCourseSeo, buildCourseSchema, cleanFaqQuestion } from '../src/data/courses';
export { FAQ_ITEMS } from '../src/data/homeFaqs';
export { OFFICIAL_BLOG_POSTS } from '../src/data/officialBlogPosts';
