import React, { useEffect, useRef } from "react";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** id of the element that names the dialog (usually its heading). */
  labelledBy?: string;
  /** Extra classes for the dialog element itself. */
  className?: string;
  /** Accessible name when no heading id is available. */
  label?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Modal built on the native <dialog> element.
 *
 * Using `showModal()` instead of a hand-rolled overlay gives us, for free:
 *   - focus trapping and focus restoration,
 *   - Escape-to-close (the `cancel` event),
 *   - an inert page behind the dialog for screen readers,
 *   - the `::backdrop` pseudo-element (styled in index.css).
 *
 * The dialog element itself is always mounted (so `showModal()` has a node to
 * act on), but children only render while open, which keeps expensive content
 * — the settings form's data fetching, for example — lazy.
 */
export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  labelledBy,
  label,
  className,
  testId,
  children,
}) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === "function") {
          try {
            dialog.showModal();
          } catch {
            // jsdom and older browsers: fall back to the `open` attribute.
            dialog.setAttribute("open", "");
          }
        } else {
          dialog.setAttribute("open", "");
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === "function") {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute("open");
        }
      } else {
        dialog.removeAttribute("open");
      }
    }
  }, [open]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    // A click that lands on the <dialog> itself (not its content) is a
    // backdrop click — close, matching every other modal the user meets.
    const onClick = (event: MouseEvent) => {
      if (event.target === dialog) onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("click", onClick);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("click", onClick);
    };
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      data-testid={testId}
      className={"modal " + (className ?? "")}
    >
      {open ? children : null}
    </dialog>
  );
};
