import { HydrationMarker } from "./hydration-marker";

export default function Home() {
  return <main>
    <h1>BrightPath Main Admin Portal (spike)</h1>
    <p data-route="home">Test-only page. Dummy data only.</p>
    {/* Plain <img>: this spike checks the portal-owned static asset path directly. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img src="/admin-mark.png" alt="Main Admin portal mark" width={16} height={16} />
    <a href="/teachers/dummy-1">Open dummy Teacher</a>
    <HydrationMarker />
  </main>;
}
