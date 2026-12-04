import React, { useState } from 'react';
import styles from './CourseDetailPage.module.css';
import Navbar from '../../components/common/Navbar';
import Footer from '../../components/common/Footer';
import SEO from '../../components/common/SEO';

import { COURSE_REGISTRY, buildCourseSchema, getCourseSeo } from '../../data/courses';
export { COURSE_REGISTRY } from '../../data/courses';
export type { CourseData } from '../../data/courses';

interface CourseDetailPageProps {
  courseSlug: string;
  onNavigateHome?: () => void;
  onNavigateCourses?: () => void;
}

export const CourseDetailPage: React.FC<CourseDetailPageProps> = ({
  courseSlug,
  onNavigateHome,
  onNavigateCourses,
}) => {
  const isKnownCourse = Boolean(COURSE_REGISTRY[courseSlug]);
  const course = COURSE_REGISTRY[courseSlug] || COURSE_REGISTRY['beginner-course'];
  const [openSyllabusIndex, setOpenSyllabusIndex] = useState<number | null>(0);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);

  const isEmp = course.category === 'music-production';
  const empLevels = [
    { name: 'Level 1', slug: 'beginner-course' },
    { name: 'Level 2', slug: 'intermediate-course' },
    { name: 'Level 3', slug: 'audio-engineering-diploma' },
    { name: 'Level 4', slug: 'mixing-mastering-course' },
  ];
  const djLevels = [
    { name: 'Level 1', slug: 'basic-dj-course' },
    { name: 'Level 2', slug: 'pro-dj-course' },
    { name: 'Level 3', slug: 'advanced-dj-performance' },
  ];
  const activeLevels = isEmp ? empLevels : djLevels;

  const navigateToRoute = (path: string) => {
    window.history.pushState({}, '', path);
    window.dispatchEvent(new Event('popstate'));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleEnrollClick = () => {
    navigateToRoute('/contact');
  };

  const handleCoursesClick = () => {
    if (onNavigateCourses) {
      onNavigateCourses();
    } else {
      navigateToRoute('/courses');
    }
  };

  const courseSchema = buildCourseSchema(course);
  const courseSeo = getCourseSeo(course);

  return (
    <div className={styles.pageContainer}>
      <SEO
        title={courseSeo.title}
        description={courseSeo.description}
        keywords={`Soundabode, ${course.title}, ${course.skillsPills.join(', ')}, Music Production Pune`}
        canonical={`https://soundabode.com/courses/${course.slug}`}
        noindex={!isKnownCourse}
        schema={courseSchema}
      />
      <Navbar
        activePage="courses"
        onNavigate={(page) => {
          if (page === 'home' && onNavigateHome) {
            onNavigateHome();
          } else if (page === 'courses' && onNavigateCourses) {
            onNavigateCourses();
          }
        }}
      />

      <main className={styles.container} role="main">
        {/* BREADCRUMB */}
        <nav className={styles.breadcrumb} aria-label="Breadcrumb navigation">
          <span className={styles.breadcrumbLink} onClick={() => onNavigateHome && onNavigateHome()}>
            Home
          </span>
          <span className={styles.breadcrumbSeparator}>/</span>
          <span className={styles.breadcrumbLink} onClick={handleCoursesClick}>
            Courses
          </span>
          <span className={styles.breadcrumbSeparator}>/</span>
          <span style={{ color: '#ffffff', fontWeight: 600 }}>{course.levelNumber}</span>
        </nav>

        {/* HERO SECTION */}
        <section className={styles.hero} aria-label="Course Header">
          <div>
            <div className={styles.heroKicker}>{course.kicker}</div>
            <h1 className={styles.heroHeading}>
              {course.title}
              <span className={styles.gradientText}>{course.titleGradient}</span>
            </h1>
            <p className={styles.heroSubtitle}>{course.subtitle}</p>
            <p className={styles.heroDesc}>{course.description}</p>

            <div className={styles.heroMetaRow}>
              {course.metaPills.map((pill, idx) => (
                <span key={idx} className={styles.metaPill}>
                  {pill}
                </span>
              ))}
            </div>

            <div className={styles.ctaRow}>
              <button type="button" onClick={handleEnrollClick} className={styles.btnPrimary}>
                ENROLL NOW
              </button>
              {activeLevels.map((lvl) => {
                const isActive = lvl.slug === course.slug;
                return (
                  <button
                    key={lvl.slug}
                    type="button"
                    className={`${styles.btnOutline} ${isActive ? styles.btnActive : ''}`}
                    onClick={() => navigateToRoute(`/courses/${course.category}/${lvl.slug}`)}
                  >
                    {lvl.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className={styles.consolePromoCard} role="region" aria-label="Interactive Soundabode Live DJ Console">
              <div className={styles.consoleCardHeader}>
                <div className={styles.consoleTag}>
                  <span>VIRTUAL STUDIO ENGINE</span>
                </div>
                <span className={styles.modelTag}>DDJ-FLX4</span>
              </div>

              <div className={styles.consoleCardContent}>
                <h3 className={styles.consoleCardTitle}>Try Interactive DJ Console</h3>
                <p className={styles.consoleCardDesc}>
                  Practice real-time track mixing, beatmatching, and 3-band EQ controls live in your browser.
                </p>
              </div>

              <button
                type="button"
                className={styles.consoleCardBtn}
                onClick={() => navigateToRoute('/try-now')}
              >
                <span>Launch Live Console</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </button>
            </div>
          </div>
        </section>

        {/* OVERVIEW + QUICK FACTS */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>COURSE OVERVIEW</h2>
            <p className={styles.sectionSubtitle}>
              In this program, you’ll explore every key aspect of music creation - from building melodies and beats to recording, editing, and arranging your complete project.
            </p>
          </div>

          <div className={styles.twoColumn}>
            <div className={styles.card}>
              <p className={styles.muted} style={{ marginTop: 0 }}>
                {course.overviewDesc}
              </p>
              <ul className={styles.bullets}>
                {course.overviewBullets.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>

            <div className={styles.card}>
              <h3>QUICK FACTS</h3>
              <div className={styles.detailsGrid}>
                <div className={styles.detailItem}>
                  <div className={styles.detailLabel}>DURATION</div>
                  <div className={styles.detailValue}>{course.duration}</div>
                </div>
                <div className={styles.detailItem}>
                  <div className={styles.detailLabel}>FEE</div>
                  <div className={styles.detailValue}>{course.fee}</div>
                </div>
                <div className={styles.detailItem}>
                  <div className={styles.detailLabel}>START WITH</div>
                  <div className={styles.detailValue}>{course.deposit}</div>
                </div>
                <div className={styles.detailItem}>
                  <div className={styles.detailLabel}>MODE</div>
                  <div className={styles.detailValue}>{course.mode}</div>
                </div>
              </div>

              <a
                href={course.brochureUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={styles.brochureLink}
              >
                Download Complete Course Brochure (PDF)
              </a>
            </div>
          </div>
        </section>

        {/* COURSE OBJECTIVES */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>COURSE OBJECTIVES</h2>
            <p className={styles.sectionSubtitle}>
              Clear learning goals so you know exactly what you’ll be able to do by the end of {course.levelNumber}.
            </p>
          </div>

          <div className={styles.grid2}>
            <div className={styles.card}>
              <ul className={styles.bullets}>
                {course.objectivesBullets.map((obj, idx) => (
                  <li key={idx}>{obj}</li>
                ))}
              </ul>
            </div>

            <div className={styles.card}>
              <h3>SKILLS YOU’LL WORK TOWARD</h3>
              <div className={styles.pillRow}>
                {course.skillsPills.map((s, idx) => (
                  <span key={idx} className={styles.pill}>
                    {s}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* WHAT YOU WILL LEARN */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>WHAT YOU’LL LEARN (CONDENSED OVERVIEW)</h2>
            <p className={styles.sectionSubtitle}>
              A module-wise look at the core topics covered inside the {course.levelNumber} course.
            </p>
          </div>

          <div className={styles.grid2}>
            {course.curriculum.map((curr, idx) => (
              <div key={idx} className={styles.card}>
                <h3>{curr.title1}</h3>
                <ul className={styles.bullets}>
                  {curr.bullets1.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>

                <h3 style={{ marginTop: '16px' }}>{curr.title2}</h3>
                <ul className={styles.bullets}>
                  {curr.bullets2.map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* WHY SOUNDABODE */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>WHY CHOOSE SOUNDABODE</h2>
            <p className={styles.sectionSubtitle}>
              A training environment built like a modern electronic music studio - not just a classroom.
            </p>
          </div>

          <div className={styles.card}>
            <ul className={styles.bullets}>
              {course.whySoundabodeBullets.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        </section>

        {/* DETAILED SYLLABUS ACCORDION */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>DETAILED COURSE SYLLABUS</h2>
            <p className={styles.sectionSubtitle}>Explore the step-by-step module breakdown.</p>
          </div>

          <div className={styles.accordionList}>
            {course.syllabusModules.map((mod, idx) => {
              const isOpen = openSyllabusIndex === idx;
              return (
                <div key={idx} className={styles.accordionItem}>
                  <button
                    type="button"
                    className={styles.accordionHeader}
                    onClick={() => setOpenSyllabusIndex(isOpen ? null : idx)}
                  >
                    <span>{mod.title}</span>
                    <span>{isOpen ? '−' : '+'}</span>
                  </button>
                  {isOpen && <div className={styles.accordionBody}>{mod.desc}</div>}
                </div>
              );
            })}
          </div>
        </section>

        {/* TOOLS & SOFTWARE */}
        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>TOOLS &amp; GEAR YOU WILL MASTER</h2>
          </div>

          <div className={styles.pillRow}>
            {course.tools.map((tool, idx) => (
              <span key={idx} className={styles.pill} style={{ fontSize: '13px', padding: '8px 14px' }}>
                {tool}
              </span>
            ))}
          </div>
        </section>

        {/* FAQS */}
        {course.faqs.length > 0 && (
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionTitle}>FREQUENTLY ASKED QUESTIONS</h2>
            </div>

            <div className={styles.accordionList}>
              {course.faqs.map((faq, idx) => {
                const isOpen = openFaqIndex === idx;
                return (
                  <div key={idx} className={styles.accordionItem}>
                    <button
                      type="button"
                      className={styles.accordionHeader}
                      onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                    >
                      <span>{faq.question}</span>
                      <span>{isOpen ? '−' : '+'}</span>
                    </button>
                    {isOpen && <div className={styles.accordionBody}>{faq.answer}</div>}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* BOTTOM CALLOUT */}
        <section className={styles.enrollBottom}>
          <div>
            <h3 className={styles.enrollBottomTitle}>READY TO START YOUR MUSIC CAREER?</h3>
            <div className={styles.muted} style={{ marginTop: '4px' }}>
              Pay ₹35,000 to reserve your seat. Flexible installments available.
            </div>
          </div>
          <div className={styles.actions}>
            <button type="button" onClick={handleEnrollClick} className={styles.btnPrimary}>
              ENROLL NOW
            </button>
            <button type="button" onClick={handleCoursesClick} className={styles.btnOutline}>
              VIEW ALL COURSES
            </button>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
};

export default CourseDetailPage;
