const params = new URLSearchParams(window.location.search)
const deadline = Number(params.get('deadline'))
const expires = Number(params.get('expires'))
document.querySelector('p').textContent = params.get('body')
function tick () {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return
  document.querySelector('strong').textContent = params.get('title').replace('__seconds__', Math.ceil(remaining / 1000))
  setTimeout(tick, remaining % 1000 || 1000)
}
tick()
setTimeout(() => document.querySelector('main').classList.add('closing'), Math.max(0, expires - Date.now() - 160))
