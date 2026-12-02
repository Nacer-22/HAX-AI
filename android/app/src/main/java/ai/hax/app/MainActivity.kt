package ai.hax.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

private val bg=Color(0xFF08090D); private val panel=Color(0xFF171922); private val red=Color(0xFFE50924)
private val http=OkHttpClient.Builder().callTimeout(java.time.Duration.ofSeconds(120)).build()
class MainActivity:ComponentActivity(){ override fun onCreate(savedInstanceState:Bundle?){super.onCreate(savedInstanceState);val prefs=getSharedPreferences("hax",MODE_PRIVATE);setContent{HaxApp(prefs.getString("server",BuildConfig.DEFAULT_SERVER_URL)?:BuildConfig.DEFAULT_SERVER_URL,prefs.getString("token","")?:"",{s->prefs.edit().putString("server",s).apply()},{t->prefs.edit().putString("token",t).apply()})}} }
data class Message(val role:String,val text:String)
@Composable fun HaxApp(initialServer:String,initialToken:String,saveServer:(String)->Unit,saveToken:(String)->Unit){
 var server by remember{mutableStateOf(initialServer)};var token by remember{mutableStateOf(initialToken)};var showSettings by remember{mutableStateOf(initialToken.isBlank())};var prompt by remember{mutableStateOf("")};var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf("")};val messages= remember{mutableStateListOf(Message("assistant","أهلاً بك! أنا HAX.ai. كيف يمكنني مساعدتك اليوم؟"))};val scope= rememberCoroutineScope()
 MaterialTheme(colorScheme=darkColorScheme(primary=red,background=bg,surface=panel)){
  Column(Modifier.fillMaxSize().background(bg).padding(14.dp)){
   Row(verticalAlignment=Alignment.CenterVertically,modifier=Modifier.fillMaxWidth()){Text("HAX",fontSize=29.sp,color=Color.White);Text(".ai",fontSize=29.sp,color=red);Spacer(Modifier.weight(1f));TextButton(onClick={showSettings=!showSettings}){Text("الإعدادات",color=Color.LightGray)}}
   if(showSettings){Surface(color=panel,shape=RoundedCornerShape(16.dp),modifier=Modifier.fillMaxWidth()){Column(Modifier.padding(12.dp)){Text("اتصال الخادم",color=Color.White);OutlinedTextField(value=server,onValueChange={server=it},modifier=Modifier.fillMaxWidth(),label={Text("رابط HAX Server")},singleLine=true);OutlinedTextField(value=token,onValueChange={token=it},modifier=Modifier.fillMaxWidth(),label={Text("رمز الوصول")},singleLine=true);Text("أدخل عنوان خادم HAX ورمز الوصول الذي أنشأته على الخادم. لا تستخدم مفتاح مزود النموذج هنا.",color=Color.Gray,fontSize=11.sp);Button(onClick={saveServer(server.trim());saveToken(token.trim());showSettings=false},modifier=Modifier.align(Alignment.End)){Text("حفظ")}}}}
   Spacer(Modifier.height(10.dp));LazyColumn(Modifier.weight(1f).fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(10.dp)){itemsIndexed(messages){_,m->Row(Modifier.fillMaxWidth(),horizontalArrangement=if(m.role=="user")Arrangement.End else Arrangement.Start){Surface(color=if(m.role=="user")Color(0xFF451522) else panel,shape=RoundedCornerShape(16.dp),modifier=Modifier.fillMaxWidth(0.88f)){Text(m.text,color=Color.White,modifier=Modifier.padding(14.dp))}}};if(busy)item{Text("HAX يكتب...",color=red)}}
   if(error.isNotBlank())Text(error,color=Color(0xFFFF8A8A),fontSize=12.sp)
   Row(verticalAlignment=Alignment.CenterVertically){OutlinedTextField(value=prompt,onValueChange={prompt=it},modifier=Modifier.weight(1f),placeholder={Text("اسأل HAX.ai...")},maxLines=4,enabled=!busy);Spacer(Modifier.width(8.dp));Button(enabled=prompt.isNotBlank()&&!busy&&token.isNotBlank(),onClick={val q=prompt.trim();prompt="";error="";messages.add(Message("user",q));busy=true;scope.launch{try{val answer=withContext(Dispatchers.IO){chat(server,token,messages.toList())};messages.add(Message("assistant",answer))}catch(e:Exception){error=e.message?:"تعذر الاتصال بالخادم"}finally{busy=false}}}){Text("إرسال")}}
  }
 }
}
private fun chat(server:String,token:String,history:List<Message>):String{
 val arr=JSONArray();history.forEach{arr.put(JSONObject().put("role",it.role).put("content",it.text))};val body=JSONObject().put("messages",arr).toString().toRequestBody("application/json".toMediaType())
 val req=Request.Builder().url(server.trimEnd('/')+"/api/chat").header("Authorization","Bearer "+token).post(body).build();http.newCall(req).execute().use{res->if(!res.isSuccessful)throw IllegalStateException("HTTP "+res.code+": "+(res.body?.string()?:""));val out=StringBuilder();res.body?.source()?.let{source->while(!source.exhausted()){val line=source.readUtf8Line()?:continue;if(line.startsWith("data: ")){val data=line.removePrefix("data: ");if(data=="[DONE]")break;val json=JSONObject(data);if(json.has("delta"))out.append(json.getString("delta"));if(json.has("error"))throw IllegalStateException(json.getString("error"))}}};return out.toString().ifBlank{"لم يصل رد من النموذج."}}
}
