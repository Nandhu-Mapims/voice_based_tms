// Star ratings employees give when they close a ticket, credited to whoever resolved it: the
// staff member's own Account page and the admin Employees page show them with this summary;
// the Reports page uses StarsView in its top-rated staff table.

/** Five stars filled to `value` (1 decimal), read-only. */
export function StarsView({ value, label, size = 'md' }) {
  const width = Math.max(0, Math.min(5, value ?? 0)) * 20;
  return (
    <span className={`stars-view stars-${size}`} role="img" aria-label={label}>
      <span className="stars-fill" style={{ width: `${width}%` }} />
    </span>
  );
}

const shortDate = (value, locale) =>
  new Date(value).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Average, how many of each star, and the latest ratings with their ticket and comment.
 * `ratings` is { count, average, stars: [n1..n5], recent: [{ ticket, number, rating, at, comment }] }.
 */
export function RatingSummary({ t, ratings }) {
  if (!ratings?.count) return <p className="hint">{t('ratingsNone')}</p>;
  const max = Math.max(1, ...ratings.stars);
  return (
    <div className="rating-summary">
      <div className="rating-overview">
        <div className="rating-score">
          <strong>{ratings.average.toFixed(1)}</strong>
          <StarsView value={ratings.average} label={t('ratingOf', { n: ratings.average })} />
          <small>
            {ratings.count === 1 ? t('ratingsOne') : t('ratingsMany', { n: ratings.count })}
          </small>
        </div>
        <ul className="rating-bars" aria-label={t('ratingsSpread')}>
          {[5, 4, 3, 2, 1].map((n) => (
            <li key={n}>
              <span className="rating-bar-label">
                {n}
                <span aria-hidden="true"> ★</span>
              </span>
              <span className="rating-bar" aria-hidden="true">
                <span style={{ width: `${(ratings.stars[n - 1] / max) * 100}%` }} />
              </span>
              <span className="rating-bar-count">{ratings.stars[n - 1]}</span>
            </li>
          ))}
        </ul>
      </div>
      {ratings.recent?.length > 0 && (
        <>
          <h4 className="rating-recent-title">{t('ratingsRecent')}</h4>
          <ul className="rating-recent">
            {ratings.recent.map((item) => (
              <li key={item.ticket}>
                <div className="rating-recent-head">
                  <a href={`#/ticket/${item.ticket}`}>{item.number}</a>
                  <StarsView
                    value={item.rating}
                    size="sm"
                    label={t('ratingOf', { n: item.rating })}
                  />
                  <small>{shortDate(item.at, t.locale)}</small>
                </div>
                {item.comment && <q>{item.comment}</q>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
