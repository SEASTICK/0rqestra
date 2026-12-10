const nameInput = document.getElementById("name");
const button = document.getElementById("greet");
const greeting = document.getElementById("greeting");

async function sayHello() {
  const name = nameInput.value.trim();
  const url = name ? `/api/hello?name=${encodeURIComponent(name)}` : "/api/hello";
  try {
    const res = await fetch(url);
    const data = await res.json();
    if (res.ok) {
      greeting.classList.remove("error");
      greeting.textContent = data.message;
    } else {
      greeting.classList.add("error");
      greeting.textContent = data.error || "Something went wrong";
    }
  } catch {
    greeting.classList.add("error");
    greeting.textContent = "Could not reach the server";
  }
}

button.addEventListener("click", sayHello);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sayHello();
});
