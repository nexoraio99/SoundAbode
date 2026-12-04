// Site-wide SEO configuration: business facts, per-page titles/descriptions and
// shared JSON-LD. Read by the React pages at runtime and by scripts/prerender.mjs
// at build time, so the static HTML and the rendered app always agree.
import { FAQ_ITEMS } from './homeFaqs';

export const SITE = {
  url: 'https://soundabode.com',
  name: 'Soundabode',
  alternateName: 'Soundabode Academy',
  description:
    'Soundabode is a hands-on DJ, music production and audio engineering academy in Pimple Saudagar, Pune, with Ableton Live training, Pioneer CDJ studios and internships.',
  telephone: '+919975016189',
  email: 'services@soundabode.com',
  logo: 'https://soundabode.com/favicon-512x512.png',
  // 1200px studio photo used for social cards and schema `image`.
  ogImage:
    'https://ik.imagekit.io/Nex1ora2/tr:f-auto,q-70,w-1200/music-production-beginner-ableton-live-training-pune.jpg?updatedAt=1765478618544',
  address: {
    streetAddress: 'Shop No. 218, 2nd Floor, Vision 9 Mall, Kunal Icon Road, Pimple Saudagar',
    addressLocality: 'Pune',
    addressRegion: 'Maharashtra',
    postalCode: '411017',
    addressCountry: 'IN',
  },
  sameAs: [
    'https://www.instagram.com/soundabode',
    'https://www.facebook.com/soundabode',
    'https://www.youtube.com/@soundabode',
  ],
} as const;

export interface PageSeo {
  path: string;
  title: string;
  description: string;
  noindex?: boolean;
  /** Visible H1 + short intro used in the static (pre-JavaScript) HTML. */
  h1: string;
  intro: string;
}

export const PAGE_SEO = {
  home: {
    path: '/',
    title: 'DJ & Music Production Academy in Pune | Soundabode',
    description:
      'Learn DJing, music production and audio engineering in Pune. Ableton Live and Pioneer CDJ training, real studios, internships. Book a free demo class.',
    h1: 'Soundabode – DJ, Music Production & Audio Engineering Academy in Pune',
    intro:
      'Soundabode trains DJs, music producers and audio engineers in a fully equipped studio in Pimple Saudagar, Pune. Courses run from beginner to professional on Ableton Live 12 and Pioneer CDJs, in weekday or weekend batches, with a 1-month studio internship.',
  },
  courses: {
    path: '/courses',
    title: 'DJ & Music Production Courses in Pune – Fees | Soundabode',
    description:
      'All Soundabode courses in Pune: music production (4 levels), audio engineering diploma, mixing & mastering and DJ training. Fees, duration and batches.',
    h1: 'DJ, Music Production & Audio Engineering Courses in Pune',
    intro:
      'Two learning paths: music production and audio engineering (4 levels, ₹60,000 each) and DJ training (Basic ₹35,000, Pro ₹60,000, Performance path included). All courses are taught hands-on in our Pune studio.',
  },
  about: {
    path: '/about',
    title: 'About Soundabode | Music Production & DJ School in Pune',
    description:
      'Meet the Soundabode mentors and studio in Pimple Saudagar, Pune: certified Ableton trainers, working DJs and producers teaching hands-on music courses.',
    h1: 'About Soundabode',
    intro:
      'Soundabode is a hands-on music production and DJ academy in Pune run by working producers, DJs and certified Ableton Live trainers.',
  },
  contact: {
    path: '/contact',
    title: 'Contact Soundabode | DJ & Music Production School Pune',
    description:
      'Visit or call Soundabode in Vision 9 Mall, Pimple Saudagar, Pune (+91 99750 16189). Book a free demo for DJ, music production or audio engineering courses.',
    h1: 'Contact Soundabode',
    intro:
      'Call +91 99750 16189, email services@soundabode.com or visit Shop No. 218, 2nd Floor, Vision 9 Mall, Kunal Icon Road, Pimple Saudagar, Pune 411017.',
  },
  blog: {
    path: '/blog',
    title: 'Music Production & DJ Guides | Soundabode Blog',
    description:
      'Guides on music production, DJing and audio engineering from Soundabode mentors in Pune: courses, careers, salaries, gear and Ableton Live tips.',
    h1: 'Soundabode Blog',
    intro: 'Guides and tutorials on music production, DJing, audio engineering and music careers in India.',
  },
  'try-now': {
    path: '/try-now',
    title: 'Interactive DJ Console & Rekordbox Simulator | Soundabode',
    description:
      "Try Soundabode's interactive DJ console and Rekordbox trial simulator. Test your DJing and track mixing skills live online in your browser.",
    h1: 'Try Our Live DJ Console',
    intro: 'Practice beatmatching, EQ and track mixing on a browser-based DDJ-FLX4 style console. No download needed.',
  },
  terms: {
    path: '/terms',
    title: 'Terms & Conditions | Soundabode',
    description: 'Terms and conditions for Soundabode Music Production & DJ Academy, Pune.',
    h1: 'Terms & Conditions',
    intro: 'The terms that apply to courses, payments and use of the Soundabode website.',
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy Policy | Soundabode',
    description: 'How Soundabode Music Production & DJ Academy, Pune collects, uses and protects your data.',
    h1: 'Privacy Policy',
    intro: 'How we collect, use and protect personal data.',
  },
  'refund-policy': {
    path: '/refund-policy',
    title: 'Refund & Cancellation Policy | Soundabode',
    description: 'Refund and cancellation policy for Soundabode Music Production & DJ Academy courses in Pune.',
    h1: 'Refund & Cancellation Policy',
    intro: 'When and how course fees can be refunded or transferred.',
  },
  'shipping-policy': {
    path: '/shipping-policy',
    title: 'Shipping & Delivery Policy | Soundabode',
    description: 'Shipping and delivery policy for Soundabode Music Production & DJ Academy, Pune.',
    h1: 'Shipping & Delivery Policy',
    intro: 'How course materials and services are delivered.',
  },
  'admission-dj': {
    path: '/admission-dj',
    title: 'DJ Training Admission Form & Agreement | Soundabode',
    description: 'Soundabode DJ training enrolment agreement and admission form.',
    noindex: true,
    h1: 'DJ Training Admission Form',
    intro: 'Enrolment form for Soundabode DJ training students.',
  },
  'admission-emp': {
    path: '/admission-emp',
    title: 'Music Production Admission Form & Agreement | Soundabode',
    description: 'Soundabode music production enrolment agreement and admission form.',
    noindex: true,
    h1: 'Music Production Admission Form',
    intro: 'Enrolment form for Soundabode music production students.',
  },
  'cms-admin': {
    path: '/cms-admin',
    title: 'Admin – Soundabode',
    description: 'Soundabode administration panel.',
    noindex: true,
    h1: 'Admin',
    intro: '',
  },
} satisfies Record<string, PageSeo>;

export type PageKey = keyof typeof PAGE_SEO;

export const canonicalFor = (path: string) => (path === '/' ? `${SITE.url}/` : `${SITE.url}${path}`);

/** The one organization entity, referenced by @id from Course and BlogPosting schema. */
export const organizationSchema = () => ({
  '@context': 'https://schema.org',
  '@type': ['EducationalOrganization', 'LocalBusiness'],
  '@id': `${SITE.url}/#academy`,
  name: SITE.name,
  alternateName: SITE.alternateName,
  url: `${SITE.url}/`,
  logo: SITE.logo,
  image: SITE.ogImage,
  description: SITE.description,
  telephone: SITE.telephone,
  email: SITE.email,
  priceRange: '₹35,000 – ₹60,000',
  address: { '@type': 'PostalAddress', ...SITE.address },
  areaServed: { '@type': 'City', name: 'Pune' },
  sameAs: [...SITE.sameAs],
});

export const homeFaqSchema = () => ({
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ_ITEMS.map((f) => ({
    '@type': 'Question',
    name: f.question,
    acceptedAnswer: { '@type': 'Answer', text: f.answer },
  })),
});

// The organization entity is emitted once per page as a separate static script
// (#org-schema in index.html / prerender), so it is not repeated here.
export const homeSchema = () => [
  {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE.url}/#website`,
    name: SITE.name,
    url: `${SITE.url}/`,
    publisher: { '@id': `${SITE.url}/#academy` },
    inLanguage: 'en-IN',
  },
  homeFaqSchema(),
];
