import { ref } from 'vue'

const message = ref('')
let timer

export function useToast() {
  function show(msg) {
    message.value = msg
    if (timer) window.clearTimeout(timer)
    timer = window.setTimeout(() => (message.value = ''), 2600)
  }
  return { message, show }
}
