// =============================================================================
// GASTROTIME - ACCESO SEGURO DE RESTAURANTES CON FIREBASE AUTHENTICATION
// -----------------------------------------------------------------------------
// Para los restaurantes de la lista, la contraseña del terminal la comprueba
// Firebase Authentication (usuario <id>@gastrotime.app) en lugar de la que está
// guardada en Firestore. Los datos del restaurante no se mueven ni se cambian.
// El resto de restaurantes entra exactamente igual que antes.
// =============================================================================

const SECURE_LOGIN_DOMAIN = 'gastrotime.app';
const SECURE_RESTAURANTS = ['emigrante']; // id del restaurante (nombre en minúsculas, espacios -> _)

function secureRestaurantKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, '_');
}

function secureIsProtected(name) {
  return SECURE_RESTAURANTS.includes(secureRestaurantKey(name));
}

function secureGetAuth() {
  try {
    if (typeof firebase === 'undefined' || typeof firebase.auth !== 'function') return null;
    if (!isUsingFirebase()) return null;
    return firebase.auth(); // app principal: la sesión del terminal se mantiene en este dispositivo
  } catch (_) {
    return null;
  }
}

async function secureSignIn(email, password) {
  const auth = secureGetAuth();
  if (!auth) throw Object.assign(new Error('offline'), { code: 'gastrotime/offline' });
  return auth.signInWithEmailAndPassword(email, password);
}

async function secureLoadRestaurantDoc(restKey) {
  const db = getFirestoreDb();
  let snap = await db.collection('restaurants').doc(restKey).get();
  if (!snap.exists) {
    const q = await db.collection('restaurants').where('nameLower', '==', restKey.replace(/_/g, ' ')).limit(1).get();
    if (!q.empty) snap = q.docs[0];
  }
  return snap.exists ? { ...snap.data(), id: snap.id } : null;
}

function secureLoginErrorText(err) {
  const code = (err && err.code) || '';
  if (code === 'gastrotime/offline' || /network-request-failed/.test(code)) {
    return 'Este restaurante necesita conexión a internet para iniciar sesión.';
  }
  if (/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/.test(code)) {
    return 'Contraseña incorrecta.';
  }
  if (/operation-not-allowed|configuration-not-found/.test(code)) {
    return 'Falta activar el acceso con Email/Contraseña en Firebase.';
  }
  if (/too-many-requests/.test(code)) return 'Demasiados intentos. Espera unos minutos y vuelve a probar.';
  return 'No se pudo iniciar sesión. Inténtalo de nuevo.';
}

(function secureHookLogin() {
  const originalLogin = window.dbLoginRestaurant;
  if (typeof originalLogin === 'function' && !originalLogin.__secure) {
    const wrapped = async function (name, password) {
      if (!secureIsProtected(name)) return originalLogin.apply(this, arguments);
      const restKey = secureRestaurantKey(name);
      try {
        await secureSignIn(`${restKey}@${SECURE_LOGIN_DOMAIN}`, password);
      } catch (err) {
        throw new Error(secureLoginErrorText(err));
      }
      const data = await secureLoadRestaurantDoc(restKey);
      if (!data) throw new Error('Restaurante no encontrado.');
      // Misma caché local que el inicio de sesión normal
      const all = getLocalRestaurants();
      all[data.id] = { ...all[data.id], ...data, id: data.id };
      saveLocalRestaurants(all);
      return data;
    };
    wrapped.__secure = true;
    window.dbLoginRestaurant = wrapped;
  }

  const originalLogout = window.logoutRestaurant;
  if (typeof originalLogout === 'function' && !originalLogout.__secure) {
    const wrappedLogout = function () {
      const auth = secureGetAuth();
      if (auth && auth.currentUser) auth.signOut().catch(() => {});
      return originalLogout.apply(this, arguments);
    };
    wrappedLogout.__secure = true;
    window.logoutRestaurant = wrappedLogout;
  }
})();
