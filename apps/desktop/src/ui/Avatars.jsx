import React, { createContext, useContext } from 'react';

// Profile pictures of the people around you (friends, teammates, you), by user id, from the Teams
// view. Anywhere a person is shown by their initials, a picture shows instead when they have one.
export const AvatarsContext = createContext({});

const ok = (v) => typeof v === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v);

export function Pic({ userId, text, className = '', avatars = null, children = null }) {
  const context = useContext(AvatarsContext);
  const src = (avatars || context || {})[userId];
  return <span className={`${className} ${ok(src) ? 'has-picture' : ''}`.trim()} aria-hidden="true">{ok(src) ? <img src={src} alt=""/> : text}{children}</span>;
}
