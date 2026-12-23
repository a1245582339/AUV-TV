import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';

export interface BackdropCloseProps<T extends HTMLElement = HTMLDivElement> {
  onPointerDown: React.PointerEventHandler<T>;
  onMouseDown: React.MouseEventHandler<T>;
  onPointerUp: React.PointerEventHandler<T>;
  onMouseUp: React.MouseEventHandler<T>;
  onPointerCancel: React.PointerEventHandler<T>;
  onClick: React.MouseEventHandler<T>;
}

function isPrimaryButton(button: number | undefined): boolean {
  return button === undefined || button === 0;
}

/**
 * Prevents accidental modal close when the user starts a mouse/pointer press
 * (e.g. text selection inside an input) inside the modal card and drags out
 * onto the backdrop before releasing.
 *
 * Only invokes `onClose()` when BOTH the press started directly on the backdrop
 * (`e.target === e.currentTarget`) AND the resulting click occurs directly on
 * the backdrop.
 */
export function useBackdropClose<T extends HTMLElement = HTMLDivElement>(
  onClose?: () => void,
  enabled = true
): BackdropCloseProps<T> {
  const startedOnBackdropRef = useRef(false);

  useEffect(() => {
    if (!enabled || !onClose) {
      startedOnBackdropRef.current = false;
    }
  }, [enabled, onClose]);

  const onPointerDown = useCallback<React.PointerEventHandler<T>>(
    (e) => {
      if (!enabled || !onClose) {
        startedOnBackdropRef.current = false;
        return;
      }
      startedOnBackdropRef.current =
        isPrimaryButton(e.button) && e.target === e.currentTarget;
    },
    [enabled, onClose]
  );

  const onMouseDown = useCallback<React.MouseEventHandler<T>>(
    (e) => {
      if (!enabled || !onClose) {
        startedOnBackdropRef.current = false;
        return;
      }
      startedOnBackdropRef.current =
        isPrimaryButton(e.button) && e.target === e.currentTarget;
    },
    [enabled, onClose]
  );

  const onPointerUp = useCallback<React.PointerEventHandler<T>>((e) => {
    if (e.target !== e.currentTarget) {
      startedOnBackdropRef.current = false;
    }
  }, []);

  const onMouseUp = useCallback<React.MouseEventHandler<T>>((e) => {
    if (e.target !== e.currentTarget) {
      startedOnBackdropRef.current = false;
    }
  }, []);

  const onPointerCancel = useCallback<React.PointerEventHandler<T>>(() => {
    startedOnBackdropRef.current = false;
  }, []);

  const onClick = useCallback<React.MouseEventHandler<T>>(
    (e) => {
      const shouldClose =
        enabled &&
        Boolean(onClose) &&
        startedOnBackdropRef.current &&
        e.target === e.currentTarget;
      startedOnBackdropRef.current = false;
      if (shouldClose) {
        onClose?.();
      }
    },
    [enabled, onClose]
  );

  return {
    onPointerDown,
    onMouseDown,
    onPointerUp,
    onMouseUp,
    onPointerCancel,
    onClick,
  };
}
