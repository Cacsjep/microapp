// Sets the kept theme before the page is drawn, so a light page does not flash dark first.
try { if (localStorage.getItem('microservices.theme') === 'light') document.documentElement.dataset.theme = 'light' } catch (e) { /* nothing kept */ }
