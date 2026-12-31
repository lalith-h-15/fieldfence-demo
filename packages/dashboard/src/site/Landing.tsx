import { Link } from 'react-router-dom';
import { Term } from './glossary';

export function Landing() {
  return (
    <main id="main" className="landing" tabIndex={-1}>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">API security regression testing</p>
          <h1>Your API is returning fields <span className="grad">nobody meant to ship.</span></h1>
          <p className="lead">One extra line in a serializer can hand a student their own <code>risk_flag</code>. Tests pass. The screen looks the same. <Term k="BOPLA">BOPLA</Term> hides in the JSON. FieldFence checks every response against a per-role <Term k="policy">policy</Term> and fails the build when a forbidden field appears.</p>
          <div className="hero-cta">
            <Link className="cta" to="/demo">START INTERACTIVE DEMO</Link>
            <a className="btn-ghost" href="#how">How it works</a>
          </div>
          <p className="small muted">No login. Runs a real check against a private demo API in about 20 seconds.</p>
        </div>
        <figure className="hero-art" aria-label="Illustration of a response that contains a forbidden field">
          <div className="mock">
            <div className="mock-bar"><span className="m">GET</span> /api/students/101 <span className="muted">as student</span></div>
            <pre className="code" aria-hidden="true">{'{\n  "id": 101,\n  "name": "Asha Menon",\n  "email": "asha@campus.test",\n'}<span className="jl jl-bad">{'  "risk_flag": "HIGH_ATTRITION_RISK"'}<span className="badge badge-bad">⚠ forbidden</span></span>{'\n}'}</pre>
          </div>
          <figcaption className="small muted">Illustration of the problem. The demo runs it for real.</figcaption>
        </figure>
      </section>

      <section className="band" aria-labelledby="why-h">
        <h2 id="why-h">Why ordinary testing misses it</h2>
        <div className="cards3">
          <article className="card"><span className="ic" aria-hidden="true">👁</span><h3>The UI hides it</h3><p>The page only draws the fields it knows about, so a new field never shows up on screen.</p></article>
          <article className="card"><span className="ic" aria-hidden="true">✅</span><h3>Tests pass</h3><p>Functional tests check that the right fields are present. Few check that the wrong ones are absent, for every role.</p></article>
          <article className="card"><span className="ic" aria-hidden="true">🔍</span><h3>Reviews skim it</h3><p>A one-line change to a shared serializer looks harmless in a pull request. It can expose data in every endpoint that uses it.</p></article>
        </div>
      </section>

      <section id="how" className="band" aria-labelledby="how-h">
        <h2 id="how-h">How FieldFence works</h2>
        <ol className="steps">
          <li><span className="n">1</span><h3>Call as each role</h3><p>A read-only <Term k="agent">agent</Term> sends real GET requests as student, faculty and admin.</p></li>
          <li><span className="n">2</span><h3>Compare to the policy</h3><p>Every field in every response is checked: allowed, forbidden, or unknown. The rules are <Term k="frozen">frozen</Term>; no AI decides.</p></li>
          <li><span className="n">3</span><h3>Decide on new fields</h3><p>Unknown fields go to a review queue with an Allow, Block or Waive decision and a recorded reviewer.</p></li>
          <li><span className="n">4</span><h3>Gate the build</h3><p>A forbidden field returns a failing <Term k="exit">exit code</Term>, so the <Term k="gate">CI gate</Term> blocks the merge.</p></li>
        </ol>
      </section>

      <section className="band band-cta" aria-labelledby="try-h">
        <h2 id="try-h">See it happen, step by step</h2>
        <p className="lead">The demo creates a private API, changes it by one line, runs the real agent, and shows every request, response and verdict. You can pause, step through, and replay.</p>
        <div className="honest">
          <div><h3>Real</h3><p>The API, the agent, the frozen rule engine, the policy, the backend verification and findings.</p></div>
          <div><h3>Simulated, and labelled</h3><p>The pull request and the CI pipeline. This is not GitHub Actions.</p></div>
        </div>
        <Link className="cta" to="/demo">START INTERACTIVE DEMO</Link>
      </section>

      <footer className="foot">
        <span>FieldFence · INCEPTRIX 3.0</span>
        <span>Demo data is synthetic. No production data is shown.</span>
        <a href="/console/">Team sign-in</a>
      </footer>
    </main>
  );
}
