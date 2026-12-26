// Small pieces shared by the employee ticket screens.
import { useEffect, useRef } from 'react';

export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const FILE_ACCEPT = FILE_TYPES.join(',');

/** A server or connection error in words the employee can act on. */
export const errorText = (t, err) => (err?.status === 0 ? t('networkError') : err?.message);

// The employee labels speak to the requester ("waiting for your reply"); staff see these instead.
const STAFF_STATUS = {
  INFO_REQUESTED: 'Waiting for employee',
  RESOLVED: 'Resolved – awaiting confirmation',
};

export function StatusBadge({ t, status, staff }) {
  return (
    <span className={`badge status-${status.toLowerCase()}`}>
      {(staff && STAFF_STATUS[status]) || t(`status_${status}`)}
    </span>
  );
}

/** Splits picked files into those that can be uploaded and the names of those that cannot. */
export function acceptFiles(picked, alreadyChosen) {
  const accepted = [];
  const rejected = [];
  for (const file of picked) {
    if (!FILE_TYPES.includes(file.type) || file.size > MAX_FILE_BYTES) rejected.push(file.name);
    else if (alreadyChosen + accepted.length < MAX_FILES) accepted.push(file);
  }
  return {
    accepted,
    rejected,
    tooMany: alreadyChosen + picked.length - rejected.length > MAX_FILES,
  };
}

export const fileForm = (file) => {
  const form = new FormData();
  form.append('file', file, file.name);
  return form;
};

/**
 * Details opened from a list, brought into view: on a phone the list is many screens long, so
 * they would otherwise open where nobody looks. Give it a key per record. `onClose` adds a way
 * back to the list.
 */
export function Reveal({ onClose, children }) {
  const ref = useRef(null);
  useEffect(() => ref.current.scrollIntoView({ block: 'start' }), []);
  return (
    <div className="reveal" ref={ref}>
      {children}
      {onClose && (
        <button type="button" className="secondary reveal-close" onClick={onClose}>
          Close and go back to the list
        </button>
      )}
    </div>
  );
}
