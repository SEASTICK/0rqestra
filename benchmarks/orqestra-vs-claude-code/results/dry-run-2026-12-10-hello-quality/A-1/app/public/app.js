const nameInput = document.getElementById("name");
const greetButton = document.getElementById("greet");
const greeting = document.getElementById("greeting");

async function sayHello() {
  const name = nameInput.value;
  const url = name ? `/api/hello?name=${encodeURIComponent(name)}` : "/api/hello";
  try {
    const res = await fetch(url);
    const body = await res.json();
    if (res.ok) {
      greeting.classList.remove("error");
      greeting.textContent = body.message;
    } else {
      greeting.classList.add("error");
      greeting.textContent = body.error || "Request failed";
    }
  } catch {
    greeting.classList.add("error");
    greeting.textContent = "Could not reach the server";
  }
}

greetButton.addEventListener("click", sayHello);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sayHello();
});
