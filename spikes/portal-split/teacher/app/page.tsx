import { HydrationMarker } from "./hydration-marker";

export default function Home() {
  return <main>
    <h1>BrightPath Teacher Portal (spike)</h1>
    <p data-route="home">Test-only page. Dummy data only.</p>
    {/* Plain <img>: this spike checks the portal-owned static asset path directly. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src="/teacher-mark.png" alt="Teacher portal mark" width={16} height={16} />
    <a href="/classes/dummy-1">Open dummy Class</a>
    <HydrationMarker />
  </main>;
}
