import { BlogPost } from '../types/blog';
import { AuthService } from './authService';

import { OFFICIAL_BLOG_POSTS } from '../data/officialBlogPosts';

import { getApiBaseUrl } from './apiConfig';

const LOCAL_STORAGE_KEY = 'soundabode_blog_posts';
const API_BASE_URL = getApiBaseUrl();

export function formatPostContent(rawContent?: string): string {
  if (!rawContent) return '';
  const trimmed = rawContent.trim();
  if (!trimmed) return '';

  // If already rich HTML with standard tags, return as is
  if (/<(p|h1|h2|h3|h4|h5|h6|ul|ol|table|blockquote|div)\b/i.test(trimmed)) {
    return trimmed;
  }

  const formatInline = (text: string) => {
    return text
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>');
  };

  const lines = trimmed.split('\n');
  const result: string[] = [];
  let inList = false;
  let currentParagraph: string[] = [];

  const flushParagraph = () => {
    if (currentParagraph.length > 0) {
      const pText = currentParagraph.join(' ').trim();
      if (pText) {
        result.push(`<p>${formatInline(pText)}</p>`);
      }
      currentParagraph = [];
    }
  };

  const closeList = () => {
    if (inList) {
      result.push('</ul>');
      inList = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (!line) {
      flushParagraph();
      closeList();
      continue;
    }

    // Bullet points (• or - or *)
    if (/^[•\-\*]\s+/.test(line)) {
      flushParagraph();
      if (!inList) {
        result.push('<ul>');
        inList = true;
      }
      const itemContent = line.replace(/^[•\-\*]\s+/, '');
      const colonIdx = itemContent.indexOf(':');
      if (colonIdx > 0 && colonIdx < 50 && !itemContent.startsWith('http')) {
        const key = itemContent.slice(0, colonIdx);
        const rest = itemContent.slice(colonIdx + 1);
        result.push(`<li><strong>${key}:</strong>${formatInline(rest)}</li>`);
      } else {
        result.push(`<li>${formatInline(itemContent)}</li>`);
      }
      continue;
    }

    // Callout / note lines
    if (line.startsWith('📌') || line.startsWith('👉') || line.startsWith('📞') || line.startsWith('📍') || line.startsWith('Note:') || line.startsWith('Hybrid Learning Note:')) {
      flushParagraph();
      closeList();
      result.push(`<p><em>${formatInline(line)}</em></p>`);
      continue;
    }

    // Heading lines
    const isHeader =
      /^(Step \d+:|Level \d+[^:]*:|\d+\.\s+[A-Z]|Why Pune|What to Look|Soundabode Academy:|What Tools|Career Paths|Music Production Course Fees|Frequently Asked Questions|Core Ableton|Learning Ableton|What Is Audio|Core Skills|Soundabode's Diploma|Audio Engineering vs|How to Choose|The 4-Level|The Professional Gear|From Pune to|Ready to)/i.test(line) ||
      (line.length < 90 && !line.endsWith('.') && !line.endsWith(',') && !line.includes(';') && (line.endsWith('?') || /^[A-Z]/.test(line)) && i + 1 < lines.length && lines[i + 1].trim() === '');

    if (isHeader) {
      flushParagraph();
      closeList();
      result.push(`<h3>${formatInline(line)}</h3>`);
      continue;
    }

    if (inList) {
      closeList();
    }
    currentParagraph.push(line);
  }

  flushParagraph();
  closeList();

  return result.join('\n');
}

export class BlogService {
  public static formatPostContent(content?: string): string {
    return formatPostContent(content);
  }

  public static normalizePost(post: any): BlogPost {
    if (!post) return post;
    const authorName = post.author?.name || post.authorName || (typeof post.author === 'string' ? post.author : 'Soundabode');
    const authorRole = post.author?.role || post.authorRole || 'Academy Editorial';
    const authorAvatarUrl = post.author?.avatarUrl || post.authorAvatarUrl || '';

    const id = String(post.id || Date.now());
    const title = post.title || post.heading || 'Soundabode Article';
    const excerpt = post.excerpt || post.subheading || '';
    const slug =
      post.slug ||
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '') ||
      id;

    const coverImage =
      post.coverImage ||
      post.imageUrl ||
      post.metaImage ||
      'https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?q=80&w=1200&auto=format&fit=crop';
    const ogImage = post.ogImage || post.metaImage || coverImage;

    // The API's copies of the built-in posts carry no SEO fields. Fill the gaps from
    // the matching built-in post so the app's <title>/description match the static
    // HTML written by scripts/prerender.mjs (which merges the same way).
    const official = OFFICIAL_BLOG_POSTS.find((p) => p.id === id || p.slug === slug);
    const focusKeyword = post.focusKeyword || post.targetKeyword || official?.focusKeyword || '';
    const metaTitle = post.metaTitle || official?.metaTitle;
    const metaDescription = post.metaDescription || official?.metaDescription;

    let content = post.content || '';
    // If content is missing, recover from OFFICIAL_BLOG_POSTS
    if ((!content || content.trim().length < 20) && official?.content) {
      content = official.content;
    }

    content = formatPostContent(content);

    return {
      ...post,
      id,
      slug,
      title,
      excerpt,
      content,
      category: (post.category || 'ACADEMY NEWS').toUpperCase() as any,
      coverImage,
      ogImage,
      focusKeyword,
      ...(metaTitle ? { metaTitle } : {}),
      ...(metaDescription ? { metaDescription } : {}),
      tags: post.tags?.length ? post.tags : official?.tags,
      publishedAt: post.publishedAt || '2026-08-01',
      readTimeMinutes: post.readTimeMinutes || 6,
      author: {
        name: authorName,
        role: authorRole,
        avatarUrl: authorAvatarUrl,
      },
    };
  }

  private static getStoredPosts(): BlogPost[] {
    try {
      const stored = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          const hasLegacy = parsed.some((p: any) => ['post-1', 'post-2', 'post-3', 'post-4'].includes(p.id));
          if (!hasLegacy && parsed.length >= 6) {
            return parsed.map((p) => this.normalizePost(p));
          }
        }
      }
    } catch {
      // Fallback if localStorage is unavailable
    }
    // Automatically save official blogs into storage
    this.savePosts(OFFICIAL_BLOG_POSTS);
    return OFFICIAL_BLOG_POSTS;
  }

  private static savePosts(posts: BlogPost[]): void {
    try {
      const normalized = posts.map((p) => this.normalizePost(p));
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Fallback
    }
  }

  public static getAllPosts(): BlogPost[] {
    if (typeof window !== 'undefined') {
      fetch(`${API_BASE_URL}/posts`)
        .then((res) => (res.ok ? res.json() : null))
        .then((remotePosts) => {
          if (Array.isArray(remotePosts) && remotePosts.length > 0) {
            const hasLegacy = remotePosts.some((p: any) => ['post-1', 'post-2', 'post-3', 'post-4'].includes(p.id));
            if (!hasLegacy && remotePosts.length >= 6) {
              const normalized = remotePosts.map((p) => this.normalizePost(p));
              localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(normalized));
            }
          }
        })
        .catch(() => {});
    }
    return this.getStoredPosts();
  }

  /** Fetch the published post catalogue so readers on any device see admin posts. */
  public static async fetchRemotePosts(): Promise<BlogPost[]> {
    try {
      const response = await fetch(`${API_BASE_URL}/posts`);
      if (!response.ok) return this.getStoredPosts();
      const remotePosts = await response.json();
      if (!Array.isArray(remotePosts) || remotePosts.length === 0) return this.getStoredPosts();
      const posts = remotePosts.map((post) => this.normalizePost(post));
      this.savePosts(posts);
      return posts;
    } catch {
      return this.getStoredPosts();
    }
  }

  public static getFeaturedPosts(): BlogPost[] {
    const posts = this.getStoredPosts();
    return posts.filter((post) => post.isFeatured);
  }

  public static getLatestPosts(limit = 4): BlogPost[] {
    const posts = this.getStoredPosts();
    return posts.slice(0, limit);
  }

  public static getPostBySlug(slug: string): BlogPost | undefined {
    return this.getStoredPosts().find((post) => post.slug === slug);
  }

  public static searchPosts(query: string, category = 'ALL'): BlogPost[] {
    let posts = this.getStoredPosts();

    if (category && category !== 'ALL') {
      posts = posts.filter((post) => post.category === category);
    }

    if (query && query.trim() !== '') {
      const q = query.toLowerCase().trim();
      posts = posts.filter(
        (post) =>
          post.title.toLowerCase().includes(q) ||
          post.excerpt.toLowerCase().includes(q) ||
          (post.tags && post.tags.some((t) => t.toLowerCase().includes(q)))
      );
    }

    return posts;
  }

  public static createPost(newPost: BlogPost): BlogPost {
    const posts = this.getStoredPosts();
    posts.unshift(newPost);
    this.savePosts(posts);

    if (typeof window !== 'undefined') {
      fetch(`${API_BASE_URL}/posts`, {
        method: 'POST',
        headers: AuthService.getAuthHeaders(),
        body: JSON.stringify(newPost),
      }).catch((err) => console.warn('Atlas blog sync notice:', err));
    }

    return newPost;
  }

  public static updatePost(id: string, updatedFields: Partial<BlogPost>): BlogPost | null {
    const posts = this.getStoredPosts();
    const index = posts.findIndex((p) => p.id === id);
    if (index === -1) return null;

    posts[index] = this.normalizePost({ ...posts[index], ...updatedFields });
    this.savePosts(posts);

    if (typeof window !== 'undefined') {
      fetch(`${API_BASE_URL}/posts`, {
        method: 'POST',
        headers: AuthService.getAuthHeaders(),
        body: JSON.stringify(posts[index]),
      }).catch((err) => console.warn('Atlas blog update notice:', err));
    }

    return posts[index];
  }

  public static async deletePost(id: string): Promise<boolean> {
    let posts = this.getStoredPosts();
    posts = posts.filter((p) => p.id !== id);
    this.savePosts(posts);

    if (typeof window !== 'undefined') {
      try {
        const res = await fetch(`${API_BASE_URL}/posts/${id}`, {
          method: 'DELETE',
          headers: AuthService.getAuthHeaders(),
        });
        return res.ok;
      } catch (err) {
        console.warn('Atlas blog delete notice:', err);
      }
    }
    return true;
  }
}
