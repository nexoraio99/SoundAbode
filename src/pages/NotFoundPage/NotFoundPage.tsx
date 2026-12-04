import React from 'react';
import Navbar from '../../components/common/Navbar';
import Footer from '../../components/common/Footer';
import SEO from '../../components/common/SEO';

/** Shown for unknown URLs. dist/404.html serves it with a real 404 status. */
export const NotFoundPage: React.FC = () => (
  <>
    <SEO
      title="Page not found | Soundabode"
      description="This page does not exist. Browse Soundabode DJ, music production and audio engineering courses in Pune."
      noindex
    />
    <Navbar />
    <main
      role="main"
      style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: '140px 24px 80px', textAlign: 'center' }}
    >
      <div style={{ maxWidth: 560 }}>
        <h1 style={{ fontSize: 'clamp(2rem, 5vw, 3rem)', marginBottom: 16 }}>Page not found</h1>
        <p style={{ opacity: 0.8, marginBottom: 32 }}>
          The link may be old or mistyped. These pages might be what you were looking for:
        </p>
        <nav aria-label="Popular pages" style={{ display: 'flex', gap: 20, justifyContent: 'center', flexWrap: 'wrap' }}>
          <a href="/">Home</a>
          <a href="/courses">All courses</a>
          <a href="/courses/basic-dj-course">DJ course</a>
          <a href="/courses/beginner-course">Music production course</a>
          <a href="/contact">Contact</a>
        </nav>
      </div>
    </main>
    <Footer />
  </>
);

export default NotFoundPage;
