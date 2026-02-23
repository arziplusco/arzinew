import { NextRequest, NextResponse } from "next/server";
import connect from "@/lib/data";
import User from "@/models/users";
import { sendVerificationCode, generateVerificationCode } from "@/lib/sms";
import { generateUniqueReferralCode } from "@/lib/referralCodeGenerator";

export async function POST(request: NextRequest) {
  try {
    const { phone, mode } = await request.json();

    // Validate phone number format
    if (!phone || !/^09\d{9}$/.test(phone)) {
      return NextResponse.json(
        { error: "فرمت شماره تلفن صحیح نیست" },
        { status: 400 }
      );
    }

    // Validate mode (login or signup)
    if (!mode || !['login', 'signup'].includes(mode)) {
      return NextResponse.json(
        { error: "نوع درخواست نامعتبر است" },
        { status: 400 }
      );
    }

    try {
      await connect();
    } catch (dbError) {
      console.error("Database connection failed:", dbError);
      return NextResponse.json(
        { error: "خطا در اتصال به پایگاه داده" },
        { status: 503 }
      );
    }

    // Generate verification code
    const verificationCode = generateVerificationCode();
    console.log(`Generated verification code for  ${verificationCode}`);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    // Check if user exists
    let user = await User.findOne({ "contactInfo.mobilePhone": phone });

    // LOGIN MODE: Only allow existing users
    if (mode === 'login') {
      if (!user) {
        return NextResponse.json(
          { 
            error: "این شماره ثبت نشده است. لطفاً ابتدا ثبت نام کنید",
            shouldSignup: true
          },
          { status: 404 }
        );
      }

      // Update existing user's verification code
      user.verifications.phone.verificationCode = verificationCode;
      user.verifications.phone.verificationCodeExpires = expiresAt;
      user.verifications.phone.isVerified = false;

      // Ensure existing user has a referral code
      if (!user.referralCode) {
        const referralCode = await generateUniqueReferralCode();
        user.referralCode = referralCode;
        console.log(
          `Generated referral code for existing user: ${referralCode}`
        );
      }

      await user.save();
    }
    // SIGNUP MODE: Create new user or prevent duplicate signup
    else if (mode === 'signup') {
      if (user) {
        return NextResponse.json(
          { 
            error: "این شماره قبلاً ثبت شده است. لطفاً وارد شوید",
            shouldLogin: true
          },
          { status: 409 }
        );
      }
      // Generate referral code for new user
      const referralCode = await generateUniqueReferralCode();

      // Create new user with phone number only
      const username = `user_${phone.slice(-8)}`;
      const tempEmail = `${phone}@temp.arziPlus.com`;

      user = await User.create({
        username,
        referralCode,
        contactInfo: {
          mobilePhone: phone,
          email: tempEmail,
        },
        verifications: {
          phone: {
            verificationCode,
            verificationCodeExpires: expiresAt,
            isVerified: false,
          },
          email: {
            isVerified: false,
          },
        },
        status: "pending_verification",
      });

      console.log(`Created new user with referral code: ${referralCode}`);
    }

    // Send SMS
    const smsSent = await sendVerificationCode(phone, verificationCode);

    if (!smsSent) {
      return NextResponse.json(
        { error: "خطا در ارسال پیامک" },
        { status: 500 }
      );
    }

    // Check if user needs national credential verification
    const needsNationalVerification =
      !!user.nationalCredentials?.firstName &&
      user.nationalCredentials?.status !== "accepted";

    return NextResponse.json({
      message: "کد تایید به شماره شما ارسال شد",
      userId: user._id.toString(),
      isExistingUser: !!user.nationalCredentials?.firstName,
      needsNationalVerification,
      nationalCredentials: needsNationalVerification
        ? {
            status: user.nationalCredentials.status,
            hasNationalCode: !!user.nationalCredentials.nationalNumber,
          }
        : undefined,
    });
  } catch (error) {
    console.error("SMS send error:", error);
    return NextResponse.json({ error: "خطای سرور" }, { status: 500 });
  }
}
