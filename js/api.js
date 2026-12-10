"use strict";

const api = (() => {
  const CFG = { openHour: 9, closeHour: 23, currency: "₱" };
  const DEPOSIT_RATE = 0.5;
  const IMAGE_BUCKET = "site-images";
  const MAX_ROOM_IMAGES = 10;
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const IMAGE_EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  let supabaseClient;

  function client() {
    if (supabaseClient) return supabaseClient;
    const config = window.STUDIZZ1_SUPABASE;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw new Error("Supabase could not load. Check your internet connection and reload.");
    }

    if (!config || !config.url || !config.publishableKey
      || config.url.includes("PASTE_") || config.publishableKey.includes("PASTE_")) {
      throw new Error("Add your Supabase project URL and publishable key in js/supabase-config.js.");
    }
    supabaseClient = window.supabase.createClient(config.url, config.publishableKey);
    return supabaseClient;
  }

  function unwrap({ data, error }) {
    if (error) {
      const isPermissionError = error.code === "42501"
        || /row-level security|permission denied/i.test(error.message || "");
      const e = new Error(isPermissionError
        ? "You do not have permission to manage this studio. Ask an admin to assign your owner role and studio."
        : error.message || "Supabase request failed.");
      e.status = error.status || (error.code === "23505" ? 409 : 500);
      e.code = error.code;
      throw e;
    }
    return data;
  }

  function publicImageUrl(path) {
    return client().storage.from(IMAGE_BUCKET).getPublicUrl(path).data.publicUrl;
  }

  function validateImage(file) {
    if (!file) return;
    if (!IMAGE_EXTENSIONS[file.type]) {
      throw new Error("Choose a JPG, PNG, or WebP image.");
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error("Images must be 5 MB or smaller.");
    }
  }

  async function uploadRoomImage(file) {
    validateImage(file);
    const path = `rooms/${crypto.randomUUID()}.${IMAGE_EXTENSIONS[file.type]}`;
    unwrap(await client().storage.from(IMAGE_BUCKET).upload(path, file, {
      cacheControl: "3600",
      contentType: file.type,
      upsert: false,
    }));
    return path;
  }

  async function removeRoomImage(path) {
    unwrap(await client().storage.from(IMAGE_BUCKET).remove([path]));
  }

  async function cleanUpFailedImageWrite(path, error) {
    if (path) {
      try {
        await removeRoomImage(path);
      } catch (cleanupError) {
        throw new Error(`${error.message} The uploaded image could not be removed: ${cleanupError.message}`);
      }
    }
    throw error;
  }

  function requiredText(value, label) {
    if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
    return value.trim();
  }

  function validatePassword(password) {
    if (typeof password !== "string" || password.length < 8 || password.length > 72
      || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw new Error("Password must be 8–72 characters and include a letter and a number.");
    }
  }

  function requiredNumber(value, label, { minimum = 0 } = {}) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < minimum) {
      throw new Error(`${label} must be a number of ${minimum} or more.`);
    }
    return number;
  }

  function toProfile(profile) {
    return {
      id: profile.id,
      name: profile.full_name,
      email: profile.email,
      role: profile.role,
      createdAt: profile.created_at,
    };
  }

  async function profileFor(user) {
    const profile = unwrap(await client()
      .from("profiles")
      .select("id,email,full_name,role,created_at")
      .eq("id", user.id)
      .maybeSingle());
    if (!profile) throw new Error("Your account profile is missing. Contact the studio manager.");
    return toProfile(profile);
  }

  async function currentProfile() {
    const { data: sessionData, error: sessionError } = await client().auth.getSession();
    if (sessionError) throw sessionError;
    if (!sessionData.session) return null;

    const { data, error } = await client().auth.getUser();
    if (error) throw error;
    return data.user ? profileFor(data.user) : null;
  }

  const STUDIO_SELECT = "id,name,city,address,blurb,tags,owner_id,version,rooms(id,studio_id,name,description,hourly_rate,is_active,created_at,image_paths)";

  function toRoom(room) {
    return {
      id: room.id,
      studioId: room.studio_id,
      name: room.name,
      desc: room.description,
      rate: Number(room.hourly_rate),
      images: (room.image_paths || []).map(publicImageUrl),
    };
  }

  function toStudio(studio) {
    const rooms = (studio.rooms || [])
      .filter(room => room.is_active)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map(toRoom);
    return {
      id: studio.id,
      name: studio.name,
      city: studio.city,
      address: studio.address,
      blurb: studio.blurb,
      tags: studio.tags || [],
      ownerId: studio.owner_id,
      version: studio.version,
      rooms,
      cheapest: rooms.length ? Math.min(...rooms.map(room => room.rate)) : null,
    };
  }

  function toGig(gig) {
    return {
      id: gig.id,
      title: gig.title,
      act: gig.act,
      genre: gig.genre,
      price: Number(gig.price),
      city: gig.studio?.city || "Davao City",
      venue: gig.studio?.name || "Studizz1",
      studioId: gig.studio_id,
      roomId: gig.room_id,
      date: gig.event_date,
      start: gig.start_hour,
      end: gig.end_hour,
    };
  }

  function toPaymentGroup(payment) {
    if (!payment) return null;
    const total = Number(payment.total_amount);
    const deposit = Number(payment.deposit_amount);
    const expired = payment.status === "pending_payment"
      && Date.parse(payment.expires_at) <= Date.now();
    return {
      id: payment.id,
      total,
      deposit,
      remaining: Math.round((total - deposit) * 100) / 100,
      status: expired ? "expired" : payment.status,
      reference: payment.reference,
      expiresAt: payment.expires_at,
      submittedAt: payment.submitted_at,
    };
  }

  function toBooking(booking) {
    const studio = booking.studio || {};
    const room = booking.room || {};
    const customer = booking.customer || {};
    return {
      id: booking.id,
      studioId: booking.studio_id,
      roomId: booking.room_id,
      studioName: studio.name || "Studizz1",
      roomName: room.name || "Room",
      city: studio.city,
      address: studio.address,
      clientName: booking.client_name || null,
      customerName: booking.client_name || customer.full_name,
      customerEmail: booking.client_name ? null : customer.email,
      date: booking.booking_date,
      start: booking.start_hour,
      end: booking.end_hour,
      hours: booking.end_hour - booking.start_hour,
      total: Number(booking.total),
      notes: booking.notes,
      status: booking.status,
      createdAt: booking.created_at,
      payment: toPaymentGroup(booking.payment),
    };
  }

  async function requireRole(...roles) {
    const user = await currentProfile();
    if (!user) {
      const e = new Error("Log in to continue.");
      e.status = 401;
      throw e;
    }
    if (!roles.includes(user.role)) {
      const e = new Error("You don't have permission to do that.");
      e.status = 403;
      throw e;
    }
    return user;
  }

  function toISO(date) {
    const pad = number => String(number).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  const BOOKING_SELECT = [
    "id,studio_id,room_id,user_id,booking_date,start_hour,end_hour,hourly_rate,total,notes,status,client_name,payment_group_id,created_at",
    "studio:studios!bookings_studio_id_fkey(name,city,address)",
    "room:rooms!bookings_room_studio_fkey(name)",
    "customer:profiles!bookings_user_id_fkey(full_name,email)",
    "payment:booking_payment_groups!bookings_payment_group_id_fkey(id,total_amount,deposit_amount,status,reference,expires_at,submitted_at)",
  ].join(",");

  return {
    config: async () => {
      const payment = window.STUDIZZ1_GCASH || {};
      return {
        ...CFG,
        depositRate: DEPOSIT_RATE,
        gcashName: payment.name || "",
        gcashNumber: payment.number || "",
      };
    },
    publicImageUrl,

    me: async () => ({ user: await currentProfile() }),

    hasSession: async () => {
      const { data, error } = await client().auth.getSession();
      if (error) throw error;
      return Boolean(data.session);
    },

    login: async (email, password) => {
      if (typeof email !== "string" || typeof password !== "string") throw new Error("Enter your email and password.");
      const { data, error } = await client().auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error) throw error;
      return { user: await profileFor(data.user) };
    },

    register: async (name, email, password) => {
      const fullName = requiredText(name, "Name");
      const cleanEmail = requiredText(email, "Email").toLowerCase();
      validatePassword(password);
      const { data, error } = await client().auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: { full_name: fullName },
          emailRedirectTo: `${location.origin}/index.html`,
        },
      });
      if (error) throw error;
      if (!data.session) return { user: null, needsEmailConfirmation: true };
      return { user: await profileFor(data.user), needsEmailConfirmation: false };
    },

    requestPasswordReset: async email => {
      const cleanEmail = requiredText(email, "Email").toLowerCase();
      const redirectTo = new URL("login.html?mode=reset", location.href).href;
      const { error } = await client().auth.resetPasswordForEmail(cleanEmail, { redirectTo });
      if (error) throw error;
      return { ok: true };
    },

    resetPassword: async password => {
      validatePassword(password);
      const { data, error } = await client().auth.updateUser({ password });
      if (error) throw error;
      return { user: await profileFor(data.user) };
    },

    changePassword: async (currentPassword, newPassword) => {
      validatePassword(newPassword);
      if (typeof currentPassword !== "string" || !currentPassword) {
        throw new Error("Enter your current password.");
      }
      const { data: userData, error: userError } = await client().auth.getUser();
      if (userError) throw userError;
      if (!userData.user) throw new Error("Log in again before changing your password.");
      const { error: signInError } = await client().auth.signInWithPassword({
        email: userData.user.email,
        password: currentPassword,
      });
      if (signInError) throw signInError;
      const { error } = await client().auth.updateUser({ password: newPassword });
      if (error) throw error;
      return { ok: true };
    },

    logout: async () => unwrap(await client().auth.signOut()) || { ok: true },

    studios: async () => {
      const studio = unwrap(await client()
        .from("studios")
        .select(STUDIO_SELECT)
        .eq("singleton", true)
        .maybeSingle());
      return studio ? [toStudio(studio)] : [];
    },

    studio: async id => {
      const studio = unwrap(await client()
        .from("studios")
        .select(STUDIO_SELECT)
        .eq("id", id)
        .eq("singleton", true)
        .maybeSingle());
      if (!studio) {
        const e = new Error("Studio not found.");
        e.status = 404;
        throw e;
      }
      return toStudio(studio);
    },

    schedule: async (studioId, date) => {
      const rows = unwrap(await client().rpc("get_room_schedule", {
        p_studio_id: studioId,
        p_date: date,
      })) || [];
      const studio = await api.studio(studioId);
      return {
        date,
        bookings: rows.filter(row => row.kind === "booking").map(row => ({
          id: row.id,
          roomId: row.room_id,
          start: row.start_hour,
          end: row.end_hour,
          label: row.title,
          mine: row.mine,
          canCancel: row.can_cancel,
        })),
        gigs: rows.filter(row => row.kind === "gig").map(row => ({
          id: row.id,
          roomId: row.room_id,
          title: row.title,
          label: row.title,
          act: row.act,
          genre: row.genre,
          price: Number(row.price),
          studioId,
          venue: studio.name,
          city: studio.city,
          date,
          start: row.start_hour,
          end: row.end_hour,
          gig: true,
        })),
      };
    },

    managedStudios: async () => {
      await requireRole("owner", "admin");
      const studio = unwrap(await client()
        .from("studios")
        .select(STUDIO_SELECT)
        .eq("singleton", true)
        .maybeSingle());
      return studio ? [toStudio(studio)] : [];
    },

    updateStudio: async (id, body) => {
      await requireRole("owner", "admin");
      const data = unwrap(await client()
        .from("studios")
        .update({
          name: requiredText(body.name, "Name"),
          city: requiredText(body.city, "City"),
          address: requiredText(body.address, "Address"),
          blurb: body.blurb || "",
          tags: Array.isArray(body.tags) ? body.tags : String(body.tags || "").split(",").map(tag => tag.trim()).filter(Boolean),
          version: body.version + 1,
        })
        .eq("id", id)
        .eq("version", body.version)
        .select(STUDIO_SELECT)
        .maybeSingle());
      if (!data) {
        const e = new Error("Someone else changed the studio profile. Reload and try again.");
        e.status = 409;
        throw e;
      }
      return { studio: toStudio(data) };
    },

    createRoom: async (studioId, body) => {
      await requireRole("owner", "admin");
      const imagePath = body.image ? await uploadRoomImage(body.image) : null;
      try {
        const room = unwrap(await client()
          .from("rooms")
          .insert({
            studio_id: studioId,
            name: requiredText(body.name, "Room name"),
            description: body.desc || "",
            hourly_rate: requiredNumber(body.rate, "Hourly rate", { minimum: 1 }),
            image_paths: imagePath ? [imagePath] : [],
          })
          .select("id,studio_id,name,description,hourly_rate,image_paths")
          .single());
        return { room: toRoom(room) };
      } catch (error) {
        return cleanUpFailedImageWrite(imagePath, error);
      }
    },

    updateRoom: async (id, body) => {
      await requireRole("owner", "admin");
      let imagePath = null;
      const updates = {
        name: requiredText(body.name, "Room name"),
        description: body.desc || "",
        hourly_rate: requiredNumber(body.rate, "Hourly rate", { minimum: 1 }),
      };

      if (body.image) {
        const existing = unwrap(await client()
          .from("rooms")
          .select("image_paths")
          .eq("id", id)
          .single());
        const imagePaths = existing.image_paths || [];
        if (imagePaths.length >= MAX_ROOM_IMAGES) {
          throw new Error(`A room can have up to ${MAX_ROOM_IMAGES} photos.`);
        }
        imagePath = await uploadRoomImage(body.image);
        updates.image_paths = [...imagePaths, imagePath];
      }

      try {
        const room = unwrap(await client()
          .from("rooms")
          .update(updates)
          .eq("id", id)
          .select("id,studio_id,name,description,hourly_rate,image_paths")
          .single());
        return { room: toRoom(room) };
      } catch (error) {
        return cleanUpFailedImageWrite(imagePath, error);
      }
    },

    deleteRoom: async id => {
      await requireRole("owner", "admin");
      unwrap(await client().rpc("deactivate_room", { p_room_id: id }));
      return { ok: true };
    },

    bookDates: async payload => {
      const { data, error } = await client().rpc("create_bookings", {
        p_room_id: payload.roomId,
        p_dates: payload.dates,
        p_start_hour: payload.start,
        p_end_hour: payload.end,
        p_notes: payload.notes || "",
        p_client_name: payload.clientName || null,
      });
      if (error) {
        const e = new Error(error.message);
        e.status = /already taken|overlap|unavailable/i.test(error.message) ? 409 : error.status || 400;
        throw e;
      }
      if (!Array.isArray(data) || data.length !== payload.dates.length) {
        throw new Error("The booking request could not be completed. Check your bookings before trying again.");
      }
      const payment = unwrap(await client()
        .from("booking_payment_groups")
        .select("id,total_amount,deposit_amount,status,reference,expires_at,submitted_at")
        .eq("id", data[0].payment_group_id)
        .single());
      return { bookings: data.map(toBooking), payment: toPaymentGroup(payment) };
    },

    submitBookingPayment: async (id, reference) => {
      const data = unwrap(await client().rpc("submit_booking_payment", {
        p_payment_group_id: id,
        p_reference: requiredText(reference, "GCash reference"),
      }));
      const payment = Array.isArray(data) ? data[0] : data;
      if (!payment) throw new Error("Payment submission did not return a request.");
      return toPaymentGroup(payment);
    },

    pendingBookingPayments: async () => {
      await requireRole("owner", "admin");
      const rows = unwrap(await client()
        .from("booking_payment_groups")
        .select([
          "id,total_amount,deposit_amount,status,reference,created_at,expires_at,submitted_at",
          "customer:profiles!booking_payment_groups_user_id_fkey(full_name,email)",
          "bookings:bookings!bookings_payment_group_id_fkey(booking_date,start_hour,end_hour,room:rooms!bookings_room_studio_fkey(name))",
        ].join(","))
        .eq("status", "pending_review")
        .order("submitted_at", { ascending: true }));
      return rows.map(payment => ({
        ...toPaymentGroup(payment),
        customerName: payment.customer?.full_name || "Deleted user",
        customerEmail: payment.customer?.email || "",
        bookings: (payment.bookings || []).map(booking => ({
          date: booking.booking_date,
          start: booking.start_hour,
          end: booking.end_hour,
          roomName: booking.room?.name || "Room",
        })),
      }));
    },

    reviewBookingPayment: async (id, approve) => {
      await requireRole("owner", "admin");
      const data = unwrap(await client().rpc("review_booking_payment", {
        p_payment_group_id: id,
        p_approve: Boolean(approve),
      }));
      const payment = Array.isArray(data) ? data[0] : data;
      if (!payment) throw new Error("Payment review did not return a request.");
      return toPaymentGroup(payment);
    },

    cancel: async id => {
      unwrap(await client().rpc("cancel_booking", { p_booking_id: id }));
      return { ok: true };
    },

    myBookings: async () => {
      const rows = unwrap(await client()
        .from("bookings")
        .select(BOOKING_SELECT)
        .order("booking_date", { ascending: false })
        .order("start_hour", { ascending: false })
        .limit(200));
      return rows.map(toBooking);
    },

    studioBookings: async params => {
      await requireRole("owner", "admin");
      const page = Math.max(1, Number(params && params.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(params && params.limit) || 15));
      const from = (page - 1) * limit;
      let query = client()
        .from("bookings")
        .select(BOOKING_SELECT, { count: "exact" })
        .order("booking_date", { ascending: false })
        .order("start_hour", { ascending: false })
        .range(from, from + limit - 1);
      if (params && params.status) query = query.eq("status", params.status);
      if (params && params.date) query = query.eq("booking_date", params.date);
      const { data, error, count } = await query;
      if (error) unwrap({ error });
      return { bookings: data.map(toBooking), total: count || 0, page, limit };
    },

    gigs: async limit => {
      const { data, error } = await client()
        .from("gigs")
        .select("id,studio_id,room_id,title,act,genre,price,event_date,start_hour,end_hour,studio:studios!gigs_studio_id_fkey(name,city)")
        .gte("event_date", toISO(new Date()))
        .order("event_date", { ascending: true })
        .order("start_hour", { ascending: true })
        .limit(Number(limit) || 200);
      if (error) unwrap({ error });
      return data.map(toGig);
    },

    manageGigs: async () => {
      await requireRole("owner", "admin");
      const { data, error } = await client()
        .from("gigs")
        .select("id,studio_id,room_id,title,act,genre,price,event_date,start_hour,end_hour,studio:studios!gigs_studio_id_fkey(name,city)")
        .order("event_date", { ascending: false })
        .order("start_hour", { ascending: false })
        .limit(100);
      if (error) unwrap({ error });
      return data.map(toGig);
    },

    createGig: async body => {
      await requireRole("owner", "admin");
      const start = Number(body.start);
      const end = Number(body.end);
      const price = requiredNumber(body.price, "Ticket price");
      if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) {
        throw new Error("Choose a valid start and end time.");
      }
      const { data, error } = await client().rpc("create_gig", {
        p_room_id: body.roomId,
        p_title: requiredText(body.title, "Title"),
        p_act: requiredText(body.act, "Act"),
        p_genre: requiredText(body.genre, "Genre"),
        p_price: price,
        p_date: body.date,
        p_start_hour: start,
        p_end_hour: end,
      });
      if (error) {
        const e = new Error(error.message);
        e.status = /already taken|overlap/i.test(error.message) ? 409 : error.status || 400;
        throw e;
      }
      return { gig: toGig(Array.isArray(data) ? data[0] : data) };
    },

    deleteGig: async id => {
      await requireRole("owner", "admin");
      const { data, error } = await client().from("gigs").delete().eq("id", id).select("id").maybeSingle();
      if (error) unwrap({ error });
      if (!data) {
        const e = new Error("Event not found or you do not have permission to delete it.");
        e.status = 404;
        throw e;
      }
      return { ok: true };
    },

    users: async params => {
      await requireRole("admin");
      const page = Math.max(1, Number(params && params.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(params && params.limit) || 15));
      const from = (page - 1) * limit;
      const { data, error, count } = await client()
        .from("profiles")
        .select("id,email,full_name,role,created_at", { count: "exact" })
        .order("role")
        .order("full_name")
        .range(from, from + limit - 1);
      if (error) unwrap({ error });
      return { users: data.map(toProfile), total: count || 0, page, limit };
    },

    registeredAccounts: async params => {
      await requireRole("owner", "admin");
      const page = Math.max(1, Number(params && params.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(params && params.limit) || 15));
      const from = (page - 1) * limit;
      const { data, error, count } = await client()
        .from("profiles")
        .select("id,email,full_name,role,created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(from, from + limit - 1);
      if (error) unwrap({ error });
      return { accounts: data.map(toProfile), total: count || 0, page, limit };
    },

    setRole: async (id, role) => {
      await requireRole("admin");
      unwrap(await client().rpc("admin_set_profile_role", { p_user_id: id, p_role: role }));
      return { ok: true };
    },

    deleteUser: async () => {
      throw new Error("Delete accounts from Supabase Authentication so the auth record and profile stay in sync.");
    },
  };
})();
