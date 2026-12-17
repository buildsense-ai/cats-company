import React, { useEffect } from 'react';
import { X } from './desktop-icons';
import QRCode from './qr-code';

function resolvePhoneUploadLink(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return window.location.origin + (url.startsWith('/') ? url : '/' + url);
}

export default function PhoneUploadDialog({ session, error, subtitle, onClose }) {
  const link = resolvePhoneUploadLink(session?.upload_url);
  useEffect(() => {
    const handleEscape = event => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onClose]);

  return (
    <div
      className="v3-phone-upload-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="手机扫码上传"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="v3-phone-upload-modal">
        <div className="v3-phone-upload-header">
          <div>
            <div className="v3-phone-upload-title">手机扫码上传</div>
            <div className="v3-phone-upload-subtitle">{subtitle}</div>
          </div>
          <button className="v3-tool" type="button" aria-label="关闭手机上传" onClick={onClose} autoFocus>
            <X size={16} strokeWidth={2} />
          </button>
        </div>
        <div className="v3-phone-upload-body">
          {error ? (
            <div className="v3-phone-upload-error" role="alert">{error}</div>
          ) : link ? (
            <>
              <QRCode value={link} size={180} />
              <div className="v3-phone-upload-link">{link}</div>
            </>
          ) : (
            <div className="v3-phone-upload-loading" role="status">正在创建上传入口...</div>
          )}
        </div>
      </div>
    </div>
  );
}
