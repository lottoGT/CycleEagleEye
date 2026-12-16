import { useEffect } from 'react';
import { Notice } from '../../ui/index.js';

export function IncompleteLinkView() {
  return (
    <main
      style={{
        maxWidth: 480,
        margin: '0 auto',
        padding: '48px 20px',
      }}
    >
      <Notice tone="error" title="連結不完整">
        <p>連結不完整，請向主辦人索取完整連結。</p>
      </Notice>
    </main>
  );
}

export default function IncompleteLinkPage() {
  useEffect(() => {
    document.title = '連結不完整 · CycleEagleEye';
  }, []);

  return <IncompleteLinkView />;
}
