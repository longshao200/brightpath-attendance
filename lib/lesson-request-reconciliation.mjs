// Never replay an uncertain mutation. Poll only its exact durable server receipt.
export async function reconcileLessonRequest(intent, fetcher = fetch, pause = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await pause(2000);
    const controller = new AbortController();
    let timer;
    try {
      const response = await Promise.race([
        fetcher('/api/zoom-schedule', {method:'POST', credentials:'same-origin', cache:'no-store', signal:controller.signal,
          headers:{'content-type':'application/json'}, body:JSON.stringify({...intent, action:'lifecycle_status', lessonAction:intent.action})})
          .then(async response => ({ok:response.ok, body:await response.json()})),
        new Promise((_, reject) => { timer=setTimeout(() => {controller.abort(); reject(new Error('Receipt read timed out'));},10000); }),
      ]);
      if (response.ok && response.body.status === 'CONFIRMED') return response.body.result;
      if (!response.ok || response.body.status === 'SUPERSEDED') break;
    } catch { /* Keep the mutation outcome unknown; never issue a write. */ }
    finally { clearTimeout(timer); }
  }
  throw new Error('Lesson request timed out; its final status is unconfirmed after checking its receipt. The views will refresh automatically. Retry the exact lesson to reconcile safely.');
}
