import { useEffect, useState } from 'react';
import Footer from '../components/Footer';
import { metaFor } from '../data/seo';
import useMeta from '../hooks/useMeta';

// The page itself is only a shell: everything else arrives as its own chunk
// after the page has mounted, so none of it is part of the main bundle or of
// the prerendered HTML.
export default function Page007() {
  useMeta(metaFor('/007'));

  const [Body, setBody] = useState(null);
  useEffect(() => {
    let alive = true;
    import('../p007/Toy').then((m) => alive && setBody(() => m.default));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <div className="z7">
        <h1 className="z7-h">???</h1>
        {Body ? <Body /> : <p className="z7-wait">…</p>}
      </div>
      <Footer links={[{ to: '/', label: 'Home' }]} />
    </>
  );
}
