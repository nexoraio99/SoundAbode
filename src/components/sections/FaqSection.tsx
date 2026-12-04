import React, { useState } from 'react';
import styles from './FaqSection.module.css';

import { FAQ_ITEMS } from '../../data/homeFaqs';
export type { FaqItemData } from '../../data/homeFaqs';

export const FaqSection: React.FC = () => {
  const [openIndices, setOpenIndices] = useState<number[]>([0]);
  const [showAll, setShowAll] = useState(false);

  const toggleItem = (index: number) => {
    setOpenIndices((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
    );
  };

  const visibleItems = showAll ? FAQ_ITEMS : FAQ_ITEMS.slice(0, 6);

  return (
    <section className={styles.faqSectionWrapper} aria-label="Frequently Asked Questions">
      <div className={styles.faqContainer}>
        {/* Left Column: Heading & Contact Info */}
        <div className={styles.faqLeftCol}>
          <div className={styles.taglineRed}>GOT QUESTIONS?</div>
          <h2 className={styles.faqHeading}>
            FREQUENTLY ASKED <span className={styles.accentRed}>QUESTIONS</span>
          </h2>
          <p className={styles.faqSubtext}>
            Find answers to common questions about our DJ training, music production courses, studio hardware, and certification programs.
          </p>

          <div className={styles.contactCtaCard}>
            <h3 className={styles.ctaCardTitle}>Need direct guidance?</h3>
            <p className={styles.ctaCardText}>
              Speak directly with our lead mentors or book a free personal studio tour in Pune.
            </p>
            <a
              href="/contact"
              onClick={(e) => {
                e.preventDefault();
                window.history.pushState({}, '', '/contact');
                window.dispatchEvent(new Event('popstate'));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={styles.ctaBtn}
            >
              Talk to a Mentor →
            </a>
          </div>
        </div>

        {/* Right Column: Accordion List */}
        <div className={styles.faqRightCol}>
          <div className={styles.faqList}>
            {visibleItems.map((item, idx) => {
              const isOpen = openIndices.includes(idx);
              return (
                <div
                  key={idx}
                  className={`${styles.faqItem} ${isOpen ? styles.faqItemOpen : ''}`}
                >
                  <button
                    onClick={() => toggleItem(idx)}
                    className={styles.faqHead}
                    aria-expanded={isOpen}
                  >
                    <span className={styles.faqNumber}>{item.number}</span>
                    <span className={styles.faqTitle}>{item.question}</span>
                    <span className={styles.faqIcon}>+</span>
                  </button>

                  {isOpen && (
                    <div className={styles.faqBody}>
                      <p>{item.answer}</p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setShowAll(!showAll)}
            className={styles.showMoreBtn}
          >
            {showAll ? 'Show Fewer Questions ↑' : `Show All ${FAQ_ITEMS.length} Questions (${FAQ_ITEMS.length - 6} More) ↓`}
          </button>
        </div>
      </div>
    </section>
  );
};

export default FaqSection;
